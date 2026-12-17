# Larisin Monolith — Enterprise Multi-Vendor Commerce & Fintech Core Engine

[![CI](https://github.com/deddyrahmat/larisin-monolith/actions/workflows/ci.yml/badge.svg)](https://github.com/deddyrahmat/larisin-monolith/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-24_LTS-339933?style=flat-square&logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-12_+_Fastify-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0_ESM-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7_+_pg_Adapter-2D3748?style=flat-square&logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16_(9_Isolated_DBs)-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white)
![Midtrans](https://img.shields.io/badge/Payments-Midtrans_Snap_%26_IRIS-002855?style=flat-square)
![Architecture](https://img.shields.io/badge/Architecture-Modular_Monolith_2026-0F172A?style=flat-square)

**Larisin Monolith** adalah *core backend engine* siap pakai (*turnkey*) untuk membangun dan menskalakan platform **Multi-Vendor E-Commerce Marketplace** kelas enterprise (setara arsitektur *marketplace* modern Asia Tenggara). Dirancang dengan standar rekayasa **Modular Monolith 2026**, sistem ini menggabungkan kecepatan rilis dan efisiensi biaya infrastruktur aplikasi tunggal dengan disiplin isolasi domain tingkat microservices (**9 database PostgreSQL terpisah**, *in-process domain contracts*, dan *event-driven orchestration*).

> **Ekosistem Terpadu Larisin**
>
> | Layanan | URL Lingkungan | Keterangan |
> | --- | --- | --- |
> | **Core Backend API (Repositori Ini)** | `https://api-larisin.projectsdeddy.my.id/` | REST API `/api/v1/*`, WebSocket `/socket.io/`, & Webhook Gateway |
> | **B2C Storefront & Blog** | `https://larisin.projectsdeddy.my.id/` | Etalase belanja publik & Content-to-Commerce ([Repo Frontend](https://github.com/deddyrahmat/frontend-larisin)) |
> | **B2B Seller & Admin Portal** | `https://b2b-larisin.projectsdeddy.my.id/` | Seller Center & Back-Office Command Center ([Repo Frontend](https://github.com/deddyrahmat/frontend-larisin)) |
>
> *Catatan: Seluruh lingkungan di atas di-host secara mandiri pada home server STB (efisiensi RAM < 1 GB) melalui Cloudflare Tunnel dan aktif pada jam operasional siang hingga ~20:00 WIB. Dapat diaktifkan kapan saja di luar jam tersebut untuk sesi technical review atau live demo.*

---

## Mengapa Arsitektur Larisin Menguntungkan Bisnis?

Banyak inisiatif *marketplace* gagal mencapai profitabilitas bukan karena kekurangan fitur, melainkan karena **over-engineering infrastruktur**, kebocoran margin finansial, dan ketiadaan *trust layer* sejak awal. Larisin dirancang untuk menyelesaikan keempat masalah tersebut sesuai realitas industri 2026:

| Pilar Strategis 2026 | Masalah Umum di Pasar | Solusi Terverifikasi di Larisin Monolith | Dampak Bisnis |
| --- | --- | --- | --- |
| **Efisiensi TCO & Unit Economics** | *Premature microservices* + Apache Kafka menelan >2 GB RAM JVM hanya untuk komunikasi internal dan memperlambat tim | **Modular Monolith + Database-per-Module (9 DB)** dengan `EventEmitter2` in-process dan *asymmetric connection pooling* | Biaya server & operasional jauh lebih rendah, nol latensi serialisasi jaringan antar-domain, tetap siap diekstrak ke microservices saat trafik skala raksasa |
| **Monetisasi Terintegrasi (Built-in Revenue Engine)** | Komisi platform, biaya transfer bank, dan subsidi promo sering tidak sinkron sehingga menggerus margin kotor | **Platform Commission Engine** (`PlatformSettings`, default 2% pada subtotal produk), **IRIS Fee Pass-Through** (Rp 5.000 ditanggung vendor), dan **100% Platform-Subsidized Voucher** yang tidak memotong *net payout* penjual | Struktur margin bersih transparan di setiap `SubOrder`, dilengkapi laporan finansial **5-Step Waterfall** (ekspor XLSX/CSV) |
| **Deterministic Core (Anti Over-Engineering AI)** | Memaksakan AI pada inti transaksi justru memicu halusinasi nominal, *race condition*, dan gagal audit finansial | Seluruh logika transaksi, escrow, *double-entry ledger* `Decimal(15,2)`, dan verifikasi kriptografi berjalan **100% deterministik & auditable** | Nol risiko inkonsistensi saldo/pembayaran; API terstandarisasi siap diintegrasikan dengan layer AI-enabled kapan pun dibutuhkan |
| **Trust, Auditability & Kepatuhan UU PDP** | Penarikan dana rentan *smurfing*, sengketa tanpa bukti, dan aktivitas staf toko tidak tercatat | **4-Layer Withdrawal Engine**, *48-hour bank cooling-off*, *Dual-Control Maker-Checker* Midtrans IRIS, *180-day shop audit trail*, serta klasifikasi PII **UU PDP** | Kepercayaan tinggi dari *merchant*, pembeli, maupun auditor finansial sejak hari pertama rilis |

---

## Alur Bisnis Utama (End-to-End Business Flows)

Larisin mengelola seluruh siklus transaksi *multi-vendor marketplace* dari penemuan produk hingga pencairan dana ke rekening penjual secara otomatis dan terukur.

### 1. Siklus Makro Transaksi, Escrow & Pencairan Dana

```mermaid
flowchart LR
    B["Pembeli (B2C)"] -->|"1. Auth HS256/OTP & Cart"| C["Multi-Store Split Checkout"]
    C -->|"2. 1 ParentOrder + N SubOrder"| P["Midtrans Snap Pay-In"]
    P -->|"3. Webhook SHA-512 & WS Push"| F["Fulfillment Toko (PACKED -> SHIPPED -> COMPLETED)"]
    F -->|"4. Event suborder.completed"| W["Seller Wallet Double-Entry Escrow"]
    W -->|"5. 4-Layer Withdrawal + OTP"| I["Midtrans IRIS Disbursement"]
    F -.->|"Sengketa <= 7 Hari"| D["Dispute & Closed-Loop Refund"]
    F -.->|"Ulasan <= 30 Hari"| R["Verified Review & Dual Rating"]
    F -.->|"Chat Garansi 7 Hari"| CH["Transaction Chat (Socket.IO)"]
```

### 2. Rincian Alur Operasional Kritis

#### A. Multi-Store Split Checkout, Voucher & Closed-Loop Refund

- **Alur**: `[Pembeli]` -> Tambah produk dari berbagai toko ke keranjang (*Force-Login Cart*) -> Validasi & klaim voucher promo -> **Atomic Split Checkout** memecah 1 keranjang menjadi **1 `ParentOrder`** (invoice pembayaran gabungan) dan **N `SubOrder`** (pesanan independen per toko dengan *snapshot* harga, alamat, dan tarif komisi) -> Pembayaran via **Midtrans Snap** dengan *Authoritative Amount* dari server (anti-manipulasi nominal klien) + kunci idempotensi Redis (`15s` lock / `300s` cache) -> Verifikasi webhook `SHA-512` (`timingSafeEqual`) & pembaruan status *real-time* via WebSocket.
- **Sengketa & Pengembalian Dana (*Edge Cases*)**:
  - Jendela proteksi retur/sengketa **7 hari** pasca-`COMPLETED` dengan dukungan unggah bukti foto (maks 10 MB) dan video *multipart* 3-fase (maks 50 MB).
  - **Closed-Loop Refund** dengan penguncian baris 2-fase (`SELECT ... FOR UPDATE`) mencegah *over-refund*; mendukung *Direct Midtrans Core API Refund* (`credit_card`, `gopay`, `qris`, `shopeepay`) maupun pencatatan *ledger* terstruktur.

#### B. Merchant Onboarding, Hybrid KYC & Multi-Tenant Staff RBAC

- **Alur**: `[Calon Penjual]` -> Registrasi toko (`Idempotency-Key`) atau transisi mulus via **Cross-Domain SSO Handoff** (tiket Redis) dari B2C ke B2B -> Unggah dokumen KYC (KTP, NPWP, logo, banner dengan validasi *magic bytes* & batas dimensi `4096x4096`) -> Review & verifikasi Admin (`ACTIVE_BASIC` -> `ACTIVE_VERIFIED`).
- **Tata Kelola Tim Toko**: Pemilik toko dapat mengundang sub-akun staf menggunakan **5 preset role** atau membuat **custom tenant role** terisolasi per toko. Seluruh mutasi kritikal dicatat otomatis ke **180-Day Rolling Audit Trail** yang dapat diekspor ke XLSX/CSV.

#### C. Seller Wallet, Double-Entry Ledger & 4-Layer Withdrawal Security

- **Alur**: Saat `SubOrder` mencapai `COMPLETED`, dana bersih (`subtotal - komisi platform 2%`) otomatis masuk ke `SellerWallet` menggunakan pembukuan **Double-Entry Ledger** berbasis `Decimal(15,2)` dengan *pessimistic row locking* (`FOR UPDATE`).
- **4 Lapis Pengaman Penarikan Dana**:
  1. **Step-Up OTP & Rekening Terverifikasi**: Maksimal 3 rekening bank aktif dengan masa tunggu keamanan (*cooling-off*) **48 jam** di lingkungan produksi untuk rekening baru.
  2. **Single Active Ticket & Mandatory Buffer**: Maksimal 1 tiket penarikan aktif per toko, wajib menyisakan *operational buffer* Rp 600.000, minimal penarikan Rp 100.000, serta pemotongan biaya IRIS Rp 5.000 transparan.
  3. **Anti-Smurfing Threshold**: Penarikan harian `<= Rp 10.000.000` diproses jalur cepat (*express*), sedangkan `> Rp 10.000.000` otomatis masuk antrean `PENDING_REVIEW` tim Finance.
  4. **Fail-Closed IRIS & Maker-Checker**: Eksekusi transfer via **Midtrans IRIS** dengan mode *fail-closed* di produksi dan dukungan *Dual-Control Approval* serta verifikasi webhook *raw-body* `SHA-512`.

#### D. Trust Ecosystem: Verified Reviews, Transaction Chat & Editorial CMS

- **Verified-Purchase Reviews**: Hanya pembeli dengan `SubOrder` `COMPLETED` yang berhak mengulas (jendela 30 hari, maks 1x edit, tanpa *auto-5-star* palsu). Memisahkan **Arithmetic Mean** (transparansi UI) dari **Bayesian Average** (`C=10, m=4.2`) untuk peringkat katalog anti-manipulasi.
- **Transaction-Only Real-Time Chat**: Percakapan pembeli–penjual terikat pada `subOrderId` lewat **Socket.IO** (idempotensi `clientMessageId`, *typing indicator*, *presence*) dan **SSE Unread Stream**, aktif hingga garansi 7 hari pasca-selesai dan otomatis terbuka kembali saat terjadi sengketa.
- **Content-to-Commerce Editorial Blog**: Manajemen artikel `DRAFT -> PUBLISHED -> ARCHIVED`, kategori, tag populer, penghitung baca atomik, dan **Native Product Embedding** (`ArticleProduct`) untuk mendorong konversi organik dari konten edukasi.

---

## Peta Kapabilitas 9 Modul Domain Aktif

Seluruh kode sumber di `src/modules/` terorganisasi dalam batas domain (*bounded context*) ketat dengan aturan **Database-per-Module**:

| Modul Domain | Database PostgreSQL | Kapabilitas Bisnis Utama |
| --- | --- | --- |
| **User & IAM** (`auth`, `user`, `address`, `regions`, `wishlist`) | `larisin_users` | Dual-login (Password & OTP), HS256 JWT + Refresh Token Rotation (3-Cookie), 56 RBAC Permissions, Strict Portal Segregation, SSO B2C->B2B, Step-Up OTP, Trusted Device, Buku Alamat, Master Wilayah Indonesia (4 tingkat), Wishlist (maks 500 item) |
| **Vendor Ecosystem** (`vendor`) | `larisin_vendors` | Registrasi & Hybrid KYC Toko, Profil Toko, Manajemen Staf & Custom Role per Toko, 180-Day Audit Trail, Double-Entry Seller Wallet, Rekening Bank (48h Cooling-Off), 4-Layer Withdrawal Engine |
| **Product Catalog** (`product-catalog`) | `larisin_products` | Katalog Multi-Toko, Varian Dinamis JSON, Hierarki Kategori 3-Level, Banner & Promo dengan Pelacakan CTR, Kebijakan Diskon, In-Memory Catalog Cache, Sinkronisasi Stok & Rating Asinkron |
| **Order Engine** (`order`) | `larisin_orders` | Force-Login Multi-Store Cart, Split Checkout (`ParentOrder` + `SubOrder`), Voucher Bersubsidi Platform, State Machine Pesanan, Pembatalan & Sengketa 7 Hari + Bukti Media, Laporan 5-Step Waterfall (XLSX/CSV), `PlatformSettings` |
| **Payment Gateway** (`payment`) | `larisin_payments` | Midtrans Snap Pay-In, Verifikasi Webhook SHA-512 & FDS Guard, Active Reconciliation, Closed-Loop Refund (`FOR UPDATE` + Direct Core API), Midtrans IRIS Payout Bridge, Admin Live Inquiry, WebSocket Status Push |
| **Notification & OTP** (`notification`) | `larisin_notifications` | Event Ingestion 23+ Domain Events, Mesin OTP Redis (6-Digit CSPRNG, SHA-256, Cooldown, Lockout), Deduplikasi 24 Jam, Email 5-Driver (`smtp`, `resend`, `brevo`, `sendgrid`, `console`), 26 Template Handlebars (`.hbs`), Inbox & Preferensi Pengguna |
| **Transaction Chat** (`chat`) | `larisin_chats` | Chat Transaksi Garansi 7 Hari, Socket.IO Gateway (`/`), Idempotensi Pesan, *Presence* & *Typing* Redis, SSE Unread Stream, Unggah Media & Sesi Video Chunked |
| **Review & Rating** (`review`) | `larisin_reviews` | Verified-Purchase Eligibility + Self-Healing, Edit 1x dalam 30 Hari, Unggah Foto WebP & Video Multipart 4-Langkah, Dual Rating Engine (Arithmetic + Bayesian), Komentar 1-Level, Moderasi Admin, 3 `@Cron` Schedulers |
| **Editorial Blog CMS** (`blog`) | `larisin_blogs` | Siklus Artikel (`DRAFT`/`PUBLISHED`/`ARCHIVED`), Kategori & Tag Populer, *Native Product Embedding*, View Counter, Media Cover/Inline CDN |
| **Platform Core** (`src/core` + `media`) | *Cross-Cutting* | Fastify Adapter (`trustProxy`, Multipart 50MB), 4-Tier `ApiRateLimitGuard`, Standardized `ApiResponse<T>` Envelope & 51 `ErrorCode`, Asymmetric DB Pool Helper + Slow Query Profiler, Stateless Media Upload Gateway |

---

## Arsitektur Sistem & Topologi Runtime

```mermaid
flowchart TB
    Clients["Klien Omnichannel: B2C Storefront, B2C Blog, B2B Seller & Admin Portal"]

    subgraph AppRuntime["Larisin Monolith Runtime - Node.js 24 LTS Slim (Port 8010)"]
        HTTP["Fastify HTTP (/api/v1) + Socket.IO Adapter (/socket.io/)"]
        Security["4-Tier ApiRateLimitGuard + JwtAuthGuard + PermissionsGuard"]
        Pipeline["ValidationPipe + ResponseInterceptor + GlobalExceptionFilter"]
        Bus["EventEmitter2 In-Process Domain Event Bus"]
        Modules["9 Domain Modules + In-Process Contracts (USER, VENDOR, PRODUCT, ORDER, PAYMENT)"]
        Prisma["9 Dedicated Prisma 7 Clients (@prisma/adapter-pg)"]
    end

    PG[("PostgreSQL 16 - 9 Isolated Databases")]
    Redis[("Redis 7 - Sessions, RTR, OTP, Locks, Rate Limit, Presence")]
    Midtrans["Midtrans Platform - Snap Pay-In, Core API Refund, IRIS Payout"]
    Mailer["Multi-Driver Mailer - SMTP / Resend / Brevo / SendGrid"]
    FileGW["External File Gateway (:8001) - MinIO / WebP / Multipart Video"]

    Clients --> HTTP
    HTTP --> Security
    Security --> Pipeline
    Pipeline --> Modules
    Modules <--> Bus
    Modules --> Prisma
    Prisma --> PG
    Modules --> Redis
    Modules --> Midtrans
    Modules --> Mailer
    Modules --> FileGW
```

---

## Detail Teknologi (Verified Tech Stack)

Seluruh spesifikasi di bawah ini terverifikasi langsung dari `package.json`, `Dockerfile`, dan konfigurasi runtime aktual:

| Kategori | Teknologi & Versi | Peran Utama dalam Sistem |
| --- | --- | --- |
| **Runtime & Bahasa** | **Node.js 24 LTS** (`node:24-slim`), **TypeScript 6.0** (ESM) | Eksekusi performa tinggi berstandar LTS dengan *strict typing* |
| **Framework & HTTP** | **NestJS 12** + **Fastify Adapter** (`@fastify/cookie`, `@fastify/multipart` 50MB) | *Throughput* HTTP jauh lebih tinggi dibanding Express standar |
| **Database & ORM** | **PostgreSQL 16** + **Prisma 7.8** (`@prisma/adapter-pg`, `pg`) | 9 skema & database fisik terisolasi dengan *asymmetric pool tuning* & *slow query profiler* (`>150ms`) |
| **Cache & State** | **Redis 7** (`ioredis 6`) | *Refresh Token Rotation*, OTP, *brute-force lockout*, *idempotency lock*, *rate limiting*, dan *chat presence* |
| **Payment & Finansial** | **Midtrans Client** (Snap, Core API, IRIS), **`decimal.js`**, **`exceljs`** | Pembayaran multi-metode, *payout* bank, presisi kalkulasi uang tanpa galat *floating-point*, dan ekspor laporan XLSX/CSV |
| **Realtime & Messaging** | **Socket.IO 4.8**, **Server-Sent Events (`@Sse`)**, **`@nestjs/event-emitter`**, **`@nestjs/schedule`** | Push status pembayaran, *transaction chat*, *unread badge*, komunikasi asinkron lintas modul, dan *cron scheduler* |
| **Email & Notifikasi** | **Nodemailer 10** (5-Driver Strategy), **Handlebars 4.7** (26 `.hbs` templates), **Firebase Admin SDK** | Pengiriman email transaksi/OTP fleksibel tanpa *vendor lock-in* dan registrasi token *push notification* |
| **Keamanan & Validasi** | **JWT HS256 + RTR**, **`bcryptjs`**, **SHA-256 / SHA-512 `timingSafeEqual`**, **`class-validator`**, **`@nestjs/throttler`** | Pertahanan berlapis (*Defense-in-Depth*) dari perimeter HTTP hingga integritas *webhook* |
| **Kualitas & Kontainer** | **Oxlint** (`--type-aware`), **Prettier**, **Docker Multi-Stage Non-Root (`USER node`)** | *Linting* super cepat berbasis Rust dan image produksi minimal yang aman |

---

## Enterprise Trust & Security Layer

1. **Zero-Trust IAM & Strict Portal Segregation**: Pemisahan tegas antara sesi B2C (*customer*) dan B2B (*platform admin* / *merchant staff*) melalui 56 *granular permissions* (`global_permissions` vs `tenant_permissions`) serta rotasi *refresh token* (RTR) dengan *multi-tab grace period* 30 detik.
2. **3-Layer Rate Limiting**: Perlindungan *edge*, `ApiRateLimitGuard` 4-tier berbasis Redis (`auth_sensitive: 25`, `transactional_write: 30`, `mutation: 90`, `public_read: 240` req/60s) dengan *fallback* FIFO in-memory, serta *limiter* khusus OTP & upload media (`15 req/60s`).
3. **Standardized API Contract**: Seluruh respons HTTP dibungkus konsisten oleh `ResponseInterceptor` dan `GlobalExceptionFilter` (`success`, `statusCode`, `message`, `data`, `error`, `meta: { timestamp, path, requestId, durationMs }`) dengan katalog **51 `ErrorCode`** terstandarisasi.
4. **Media & Webhook Integrity**: Validasi *magic bytes* dan dimensi gambar sebelum meneruskan ke File Gateway; verifikasi tanda tangan kriptografis `SHA-512` secara *constant-time* (`timingSafeEqual`) pada seluruh *webhook* Midtrans Pay-In dan IRIS.

---

## Panduan Quickstart 5 Menit (Local Development & Production)

### Prasyarat

- **Node.js 24 LTS** & **npm**
- **Docker & Docker Compose** (untuk PostgreSQL 16 + 9 DB dan Redis 7)

### 1. Menjalankan Lingkungan Pengembangan Lokal

```bash
# 1. Salin konfigurasi environment (default PORT=8010, PostgreSQL host port 5433)
cp .env.example .env

# 2. Nyalakan PostgreSQL 16 (otomatis inisialisasi 9 DB) & Redis 7
docker compose -f infra-monolith/docker-compose.yml up -d postgres redis

# 3. Install dependensi & generate 9 Prisma Client (otomatis via postinstall)
npm install --legacy-peer-deps

# 4. Sinkronkan seluruh 9 skema Prisma ke PostgreSQL
node scripts/push-schemas.mjs

# 5. Isi master data baseline (wilayah RI, akun QA, 30 toko, ~480 produk, voucher, artikel)
npm run seed

# 6. Jalankan server pengembangan (hot-reload)
npm run start:dev

# 7. Verifikasi kualitas kode (type-check, lint, & unit tests)
npm run typecheck && npm run lint && npm run test:unit
```

Verifikasi API aktif:

```bash
curl http://localhost:8010/api/v1
```

### 2. Deployment Produksi (Docker Multi-Stage Non-Root)

```bash
# Bangun & jalankan stack produksi (Node 24 Slim non-root + PostgreSQL 16 + Redis 7)
docker compose -f infra-monolith/docker-compose.prod.yml up --build -d
```

---

## Dokumentasi Rekayasa Mendalam (Docs-as-Code SSOT)

Repositori ini dilengkapi dokumentasi rekayasa internal berbasis **Diátaxis Framework** yang *100% Code-Verified* (mencakup diagram C4, ERD, kontrak API, katalog keamanan & audit, *onboarding* developer, hingga ADR):

- **Induk Dokumentasi**: [`docs-project/README.md`](./docs-project/README.md)
- **Infrastruktur & Docker**: [`infra-monolith/README.md`](./infra-monolith/README.md) & [`infra-monolith/01-architecture.md`](./infra-monolith/01-architecture.md)
- **Dokumentasi per Modul**:
  - [`platform-core`](./docs-project/platform-core/README.md) · [`user-module`](./docs-project/user-module/README.md) · [`vendor-module`](./docs-project/vendor-module/README.md)
  - [`product-catalog-module`](./docs-project/product-catalog-module/README.md) · [`order-module`](./docs-project/order-module/README.md) · [`payment-module`](./docs-project/payment-module/README.md)
  - [`notification-module`](./docs-project/notification-module/README.md) · [`chat-module`](./docs-project/chat-module/README.md) · [`review-module`](./docs-project/review-module/README.md) · [`blog-module`](./docs-project/blog-module/README.md)

---

## Tertarik Menggunakan atau Mengembangkan Ekosistem Larisin?

**Larisin Monolith** siap diadopsi sebagai fondasi *white-label marketplace*, proyek transformasi *e-commerce* B2C/B2B, maupun kolaborasi rekayasa *custom enterprise*. Untuk permintaan **aktivasi live demo**, *walkthrough* arsitektur, atau diskusi lisensi/implementasi, silakan hubungi pemilik repositori melalui profil GitHub [deddyrahmat](https://github.com/deddyrahmat).
