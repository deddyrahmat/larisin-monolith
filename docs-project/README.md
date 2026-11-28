# Dokumentasi Arsitektur & Rekayasa Larisin Monolith (`docs-project`)

> **Versi**: 2026.1-LTS | **Standar**: Enterprise Modular Monolith (Clean Architecture & Diátaxis Framework)
> **Status Proyek**: Aktif & Terverifikasi Kode (*Code-Verified*)

Selamat datang di repositori dokumentasi resmi **Larisin Monolith**. Direktori `docs-project/` adalah **Single Source of Truth (SSOT)** untuk seluruh spesifikasi arsitektur, model data, alur bisnis, kontrak API terstandarisasi, panduan developer, integrasi frontend, dan keputusan arsitektur (ADR) pada ekosistem Larisin.

---

## Filosofi Dokumentasi (Docs-as-Code 2026)

Dokumentasi di dalam direktori ini disusun mengikuti standar rekayasa e-commerce modern (seperti Shopee dan Tokopedia) agar **mudah dipahami bahkan oleh junior developer** serta tetap akurat saat sistem berkembang:

1. **Clean Architecture & Separation of Concerns (SoC)**: Setiap modul hanya mendokumentasikan batas kewenangan (*bounded context*) miliknya sendiri. Komunikasi lintas modul didokumentasikan secara eksplisit melalui *In-Process Contract* dan *Domain Events*.
2. **Standardized API Response**: Seluruh contoh kontrak API wajib mengikuti amplop (*envelope*) aktual yang dihasilkan oleh `ResponseInterceptor` dan `GlobalExceptionFilter` (`success`, `statusCode`, `message`, `data`, `error`, `meta: { timestamp, path, requestId, durationMs }`).
3. **Diátaxis Framework**: Pemisahan tegas antara dokumen konseptual (*explanation*), spesifikasi acuan (*reference*), panduan langkah demi langkah (*how-to*), keputusan arsitektur (*ADR*), dan arsip historis (*history*).
4. **Code-Verified & Jujur terhadap Implementasi**: Setiap dokumen wajib mencantumkan `source_of_truth` berupa path file kode aktual di `src/` atau `scripts/`. Jika terdapat *known limitation* atau *technical debt* di kode saat ini, hal tersebut dicatat secara transparan agar tidak menyesatkan tim.
5. **No Broken Links & No Redundancy**: Menghindari duplikasi konten antar-dokumen dengan tautan silang (*cross-link*) ke dokumen SSOT terkait.

Panduan gaya penulisan, aturan format, dan daftar periksa review dapat dibaca di [CONTRIBUTING-DOCS.md](./CONTRIBUTING-DOCS.md). Bagi *junior developer* yang baru bergabung di Hari ke-1, mulai dari [Panduan Onboarding Developer Monolith (Day-1)](./platform-core/50-guides/junior-developer-onboarding.md).

> [!WARNING] Catatan Pengecualian & Batas Lintas Modul (Code-Verified)
> Agar junior developer tidak bingung membedakan antara **desain target arsitektur** vs **perilaku aktual kode saat ini**, perhatikan 4 fakta lintas modul terverifikasi berikut:
>
> 1. **Pengecualian Tunggal Database-per-Module (Tech Debt)**: Seluruh 9 modul terverifikasi patuh melarang ekspor `PrismaService`, dengan **1 pengecualian legacy**: `OrderModule` (`src/modules/order/order.module.ts:83`) masih mengekspor `OrderPrismaService` yang diinjeksi langsung oleh [ChatModule](./chat-module/README.md) (`src/modules/chat/service/room.service.ts` di 3 *call sites*: `L50`, `L222`, `L273`) hingga direfaktor ke `ORDER_CONTRACT` (lihat [ADR-0006](./chat-module/90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)).
> 2. **23 *Orphan Domain Events***: Sejumlah event `EventEmitter2` (seperti `review.reminder`, `review.created`, 5 event `article.*`, 4 event `user.*`, 6 event `product.*`/`category.*`, `admin.withdrawal_sla_reminder`, `product-stock-depleted`, `suborder.dispute_created`, dan `payment.events`) sudah dipancarkan namun **belum memiliki `@OnEvent` listener** (diberi label `[Orphan — Belum Ada Listener]` di dokumen masing-masing modul; lihat peta lengkapnya di [Katalog Notifikasi Lintas Modul](./notification-module/20-business-flows/cross-module-notification-catalog.md)).
> 3. **Ongkir Dummy (`InternalShippingService`)**: Jalur multi-store checkout aktif masih menggunakan kalkulator ongkir dummy deterministik (`10000 + ceil(w/1000)*5000 + (origin !== destination ? 10000 : 0)`) tanpa lookup tabel wilayah 4-tingkat `UserModule` maupun RajaOngkir live.
> 4. **Validasi Stok Checkout**: `ParentOrderService` saat ini belum memanggil `PRODUCT_CONTRACT.checkStockAvailability()` secara sinkron (baru dilakukan oleh `CartService` dan legacy `OrderService`), sementara pengurangan stok berjalan asinkron via event `parent_order.created`.

---

## Matriks Modul & Status Migrasi

Berikut adalah peta modul pada **Larisin Monolith** beserta status restrukturisasi dokumentasinya dari direktori legacy `docs/`:

| Modul | Lingkup & Tanggung Jawab | Status Dokumentasi | Lokasi Dokumentasi |
|---|---|:---:|---|
| **Platform & Shared Core** | Bootstrap Fastify, Response/Error Envelope (51 ErrorCode), 9-DB Pool, Master Seeding, 3-Layer Rate Limit, Stateless Media & File Gateway, Onboarding Monolith | 🟢 Verified (2026.1-LTS) | [`platform-core/`](./platform-core/README.md) |
| **User Module (IAM)** | Autentikasi, HS256 JWT + RTR, Hybrid Multi-Tenant RBAC, Profil, Media Avatar, Alamat, Wilayah RI, & Wishlist | 🟢 Verified (2026.1-LTS) | [`user-module/`](./user-module/README.md) |
| **Vendor Module** | Manajemen Toko, KYC, Kurir, Staff & Audit Log, Rekening Bank, Dompet & Withdrawal | 🟢 Verified (2026.1-LTS) | [`vendor-module/`](./vendor-module/README.md) |
| **Product Catalog** | Katalog Produk, Varian Dinamis JSON, Kategori 3-Level, Banner/Promo, Diskon, & Sinkronisasi Stok/Rating | 🟢 Verified (2026.1-LTS) | [`product-catalog-module/`](./product-catalog-module/README.md) |
| **Order Module** | Keranjang, Checkout Multi-Store, Ongkir, Voucher, State Machine Pesanan, Sengketa, & Laporan | 🟢 Verified (2026.1-LTS) | [`order-module/`](./order-module/README.md) |
| **Payment Module** | Midtrans Snap Pay-In, Webhook SHA-512, Active Reconcile, Closed-Loop Refund, Midtrans IRIS Payout, & WebSocket | 🟢 Verified (2026.1-LTS) | [`payment-module/`](./payment-module/README.md) |
| **Notification Module** | Dispatcher Multi-Channel (Email 5-Driver, Push FCM, In-App), Engine OTP Redis, 34 Tipe & 26 Template Handlebars | 🟢 Verified (2026.1-LTS) | [`notification-module/`](./notification-module/README.md) |
| **Chat Module** | Transaction Chat (Garansi 7 Hari), Socket.IO Gateway (`/`), SSE Unread Stream, File Gateway Media & Chunked Video | 🟢 Verified (2026.1-LTS) | [`chat-module/`](./chat-module/README.md) |
| **Review Module** | Verified-Purchase Eligibility, Ulasan Foto/Video, Dual Rating Engine (Arithmetic & Bayesian), Komentar, & Moderasi | 🟢 Verified (2026.1-LTS) | [`review-module/`](./review-module/README.md) |
| **Blog Module** | Content-to-Commerce CMS, Artikel Editorial, Kategori & Tag, Product Embedding, Media CDN, & SEO | 🟢 Verified (2026.1-LTS) | [`blog-module/`](./blog-module/README.md) |
| **Affiliate Module** | [Planned / RFC v3.0] Pay-Per-Sale Internal 1%–10%, Etalase `/u/[username]`, Cooling-Off H+7, & Sprint Brief AFF-BRIEF-01 (0 kode di `src/`) | 🟡 Planned (RFC v3.0) | [`affiliate-module/`](./affiliate-module/README.md) |

> *Catatan: Seluruh **270/270 berkas legacy** di folder `docs/` telah **100% terakuntansi dan terpetakan** (lihat [`platform-core/MIGRATION-MAP.md`](./platform-core/MIGRATION-MAP.md)), sehingga `docs/` kini berstatus arsip historis read-only.*

---

## Struktur Direktori Standar

Setiap modul di dalam `docs-project/` wajib menggunakan taksonomi folder seragam:

```text
docs-project/<module-name>/
├── README.md                  # Ringkasan eksekutif, quickstart, & peta baca per peran
├── CHANGELOG.md               # Log perubahan spesifikasi modul (Keep a Changelog)
├── MIGRATION-MAP.md           # Peta pemindahan & audit dokumen legacy dari docs/
├── 00-overview/               # [Explanation] Arsitektur domain, C4 diagrams, glosarium
├── 10-data-model/             # [Reference] Prisma ERD, kamus data, spesifikasi Redis keys
├── 20-business-flows/         # [Explanation] Alur bisnis end-to-end, sequence & edge cases
├── 30-api-reference/          # [Reference] Kontrak REST API, DTO, error codes, contracts
├── 40-security/               # [Reference] Katalog RBAC, kontrol keamanan, UU PDP & runbooks
├── 50-guides/                 # [How-To] Setup lokal, guard endpoint, tambah permission, testing
├── 60-frontend-integration/   # [How-To] Kontrak UI/UX B2C & B2B, token lifecycle, state sync
├── 90-decisions/              # [ADR] Architectural Decision Records (MADR 4.0)
└── 99-history/                # [History] Ringkasan audit & catatan perbaikan masa lalu
```

Template siap pakai untuk membuat dokumen modul baru tersedia di direktori [`_templates/`](./_templates/).

---

## Standar Validasi & Kualitas Dokumen

Setiap perubahan pada `docs-project/` wajib memenuhi kriteria kualitas berikut:

- **Konsistensi Format Markdown**: Seluruh berkas `.md` mematuhi aturan pada `.markdownlint.json` (spasi kosong di sekitar heading, list, dan blok kode; setiap blok kode menyertakan penanda bahasa).
- **Kebersihan Heading & Navigasi**: Tidak ada emoji maupun ekspresi LaTeX (`$\rightarrow$`) pada heading H1–H3 agar tautan anchor internal tetap stabil di GitHub, VS Code, maupun portal docs.
- **Verifikasi Tautan & `source_of_truth`**: Seluruh tautan relatif antar-dokumen valid (0 *broken links*) dan seluruh path di field `source_of_truth` benar-benar ada di repositori.
- **Diagram Deklaratif**: Seluruh diagram arsitektur, alur, ERD, dan state machine ditulis menggunakan [Mermaid.js](https://mermaid.js.org/) dengan label ter-quote bila mengandung spasi atau simbol.
