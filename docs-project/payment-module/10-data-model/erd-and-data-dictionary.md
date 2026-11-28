---
title: ERD & Kamus Data Payment Module
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/payment/schema.prisma
  - src/modules/payment/repository/payment-prisma.service.ts
  - .env.example
---

# ERD & Kamus Data Payment Module (`larisin_payments`)

Dokumen ini mendefinisikan struktur penuh database PostgreSQL khusus **`larisin_payments`** yang dikelola oleh `PaymentPrismaService` (Prisma 7 dengan adapter `@prisma/adapter-pg`, output client `@prisma/client-payment`), termasuk relasi antar-tabel, kamus kolom, enumerasi, indeks, klasifikasi data pribadi (UU PDP), serta konfigurasi *connection pool*.

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    Payment ||--o{ PaymentLog : "has many (FK onDelete: Cascade)"
    Payment ||..o{ Refund : "logical link via paymentId (NO DB FK)"

    Payment {
        String id PK "cuid()"
        String orderId UK "Unique ParentOrder/Order ID"
        String userId "Buyer User ID (indexed)"
        Float amount "Nominal tagihan (Implementation Note: Float)"
        String paymentMethod "Default: bank_transfer"
        PaymentStatus status "Default: UNPAID (indexed)"
        String transactionId UK "Nullable Midtrans transaction_id"
        String transactionToken "Nullable Snap token / URL"
        String transactionStatus "Nullable Midtrans raw status"
        String vaNumber "Nullable Virtual Account number (PII)"
        String bankCode "Nullable Bank code (BCA, BNI, dll.)"
        String maskedCard "Nullable Masked PAN e.g. 481111-1114 (PII)"
        String cardType "Nullable credit / debit"
        DateTime expiresAt "Batas waktu pembayaran"
        DateTime paidAt "Nullable waktu lunas"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    PaymentLog {
        String id PK "cuid()"
        String paymentId FK "References Payment.id (Cascade)"
        String status "Status event / tahap audit"
        String message "Ringkasan deskriptif kejadian"
        String errorCode "Nullable kode error gateway/guard"
        String errorMessage "Nullable pesan error detail"
        Json rawData "Nullable payload mentah Midtrans / audit (PII)"
        DateTime createdAt "Default: now()"
    }

    Refund {
        String id PK "cuid()"
        String paymentId "Indexed Payment.id (TANPA @relation FK)"
        Float amount "Nominal refund (Implementation Note: Float)"
        String reason "Alasan pengembalian dana"
        RefundStatus status "Default: PENDING"
        String transactionId "Nullable ID transaksi refund Midtrans / ref-auto-*"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }
```

> [!WARNING] Implementation Note
> 1. **Tipe Data `Float` untuk Kolom Uang**: Baik `Payment.amount` maupun `Refund.amount` di `src/prisma/payment/schema.prisma` saat ini didefinisikan sebagai **`Float`** (IEEE-754 double precision), **bukan `Decimal(12, 2)`**. Untuk mencegah *floating-point drift* pada perbandingan nominal webhook dan kalkulasi sisa plafon refund, lapisan aplikasi wajib menggunakan `Decimal.js` (`isGatewayAmountMatched()` di `midtrans-metadata.util.ts` dan `PaymentRefundService`). Migrasi ke `@db.Decimal(12, 2)` dicatat pada *technical debt backlog*.
> 2. **Ketiadaan Foreign Key pada `Refund.paymentId`**: Model `Refund` hanya memiliki kolom `paymentId String` dengan `@@index([paymentId])`, **tanpa deklarasi `@relation` FK** ke `Payment.id`. Integritas relasi dijaga oleh logika aplikasi (`PaymentRefundService` melakukan `SELECT ... FOR UPDATE` pada `Payment` sebelum membuat baris `Refund`).
> 3. **Tidak Ada Tabel Buyer Refund Wallet**: Seluruh skema Prisma di monolith tidak memiliki tabel dompet refund pembeli. Refund untuk kanal Virtual Account / transfer bank hanya mencatat baris `Refund` berstatus `PROCESSED` beserta metadata tujuan di `PaymentLog`.

---

## 2. Kamus Data Per Tabel

### 2.1 Tabel `Payment`

Menyimpan status otoritatif setiap pembayaran masuk (*Pay-In*) yang terhubung 1-ke-1 dengan `orderId` dari `OrderModule`.

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik catatan pembayaran. |
| `orderId` | `String` | `@unique`, `@@index` | Non-PII (Ref) | Referensi ID `ParentOrder` (atau order) dari `OrderModule`. Menjamin 1 baris pembayaran aktif per pesanan. |
| `userId` | `String` | `@@index` | Pseudonymous ID | ID pembeli pemilik pesanan; digunakan untuk anti-IDOR (`canAccessOrderPayment`, `getPaymentByOrderId`). |
| `amount` | `Float` | Required | Non-PII (Finansial) | Nominal resmi IDR yang ditarik dari `ORDER_CONTRACT.getOrderById(orderId)`. |
| `paymentMethod` | `String` | `@default("bank_transfer")` | Non-PII | Metode bayar (diisi dari DTO saat inisiasi lalu diperbarui oleh webhook Midtrans seperti `gopay`, `qris`, `credit_card`, `bank_transfer`, `echannel`, `cstore`). |
| `status` | `PaymentStatus` | `@default(UNPAID)`, `@@index` | Non-PII | Status internal pembayaran (`UNPAID`, `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUNDED`). |
| `transactionId` | `String?` | `@unique` | Non-PII (Gateway Ref) | `transaction_id` dari Midtrans setelah webhook/status inquiry masuk. |
| `transactionToken` | `String?` | Nullable | Rahasia Sesi | Menyimpan Midtrans Snap `token` (atau `redirect_url` jika token kosong) untuk re-entry pembayaran `PENDING`. |
| `transactionStatus` | `String?` | Nullable | Non-PII | Status mentah terakhir dari Midtrans (`settlement`, `capture`, `pending`, `deny`, `cancel`, `expire`, `refund`). |
| `vaNumber` | `String?` | Nullable | **PII Finansial** | Nomor Virtual Account (`va_numbers[0].va_number`, `permata_va_number`, atau `bill_key` Mandiri). |
| `bankCode` | `String?` | Nullable | Non-PII | Kode bank yang disimpan lowercase saat ekstraksi webhook (`bca`, `bni`, `bri`, `mandiri`, `permata`) dan diformat uppercase di `formatPaymentResponse()` saat respon Snap. |
| `maskedCard` | `String?` | Nullable | **PII Finansial (PCI-DSS Masked)** | Nomor kartu tersamarkan dari Midtrans (mis. `481111-1114`). Tidak pernah menyimpan PAN penuh atau CVV. |
| `cardType` | `String?` | Nullable | Non-PII | Jenis kartu (`credit` atau `debit`). |
| `expiresAt` | `DateTime` | Required | Non-PII | Waktu kedaluwarsa transaksi (default `PAYMENT_EXPIRATION_MINUTES=1440`, yaitu 24 jam). |
| `paidAt` | `DateTime?` | Nullable | Non-PII | Timestamp pasti saat pembayaran terkonfirmasi `PAID` (baik dari `settlement_time` Midtrans atau waktu server). |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Waktu pembuatan catatan pembayaran. |
| `updatedAt` | `DateTime` | `@updatedAt` | Non-PII | Waktu pembaruan terakhir catatan pembayaran. |

**Indexes `Payment`**: `@@index([orderId])` (redundant dengan `@unique`, aman), `@@index([userId])`, `@@index([status])`.

### 2.2 Tabel `PaymentLog`

Menyimpan jejak audit (*append-only*) atas setiap inisiasi pembayaran, webhook masuk, peringatan selisih nominal (`amount_mismatch_alert`), rekonsiliasi manual admin, dan hasil eksekusi refund.

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik log audit. |
| `paymentId` | `String` | FK → `Payment.id` (`onDelete: Cascade`), `@@index` | Non-PII | Relasi wajib ke transaksi pembayaran induk. |
| `status` | `String` | Required | Non-PII | Penanda tahap/peristiwa (mis. `PENDING`, `PAID`, `amount_mismatch_alert`, `manual_reconcile`, `REFUND_PROCESSED`, `REFUND_FAILED`). |
| `message` | `String` | Required | Non-PII / Audit | Pesan deskriptif manusiawi termasuk `adminId` & `notes` pada rekonsiliasi manual. |
| `errorCode` | `String?` | Nullable | Non-PII | Kode error Midtrans atau guard internal jika terjadi kegagalan. |
| `errorMessage` | `String?` | Nullable | Non-PII | Pesan galat rinci untuk investigasi SRE/Developer. |
| `rawData` | `Json?` | Nullable | **PII Sensitif** | Payload JSON mentah dari Midtrans webhook, hasil *direct refund* (termasuk flag `directRefundSucceeded`), atau metadata tujuan refund. Wajib dilindungi aksesnya (khusus `payment:read`). |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Waktu pencatatan log. |

**Indexes `PaymentLog`**: `@@index([paymentId])`.

### 2.3 Tabel `Refund`

Menyimpan setiap permintaan dan realisasi pengembalian dana (baik parsial per sub-order maupun penuh oleh admin).

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik catatan refund. |
| `paymentId` | `String` | `@@index` *(Tanpa FK DB)* | Non-PII | ID `Payment` yang di-refund. Digunakan juga oleh `PaymentRefundService` untuk menghitung akumulasi nominal refund. |
| `amount` | `Float` | Required | Non-PII (Finansial) | Nominal IDR yang dikembalikan. Diaplikasikan validasi sisa plafon via `Decimal.js` di dalam kunci `FOR UPDATE`. |
| `reason` | `String` | Required | Non-PII | Alasan pengembalian dana (dari dropdown admin atau alasan otomatis pembatalan sub-order). |
| `status` | `RefundStatus` | `@default(PENDING)` | Non-PII | Status siklus refund (`PENDING` saat Fase 1 → `PROCESSED` setelah Fase 2/3 selesai). |
| `transactionId` | `String?` | Nullable | Non-PII (Ref) | Menyimpan `refund_key` / `transaction_id` dari Midtrans Direct Refund atau kunci idempoten otomatis `ref-auto-{paymentId}-{subOrderId}` untuk pencegahan refund ganda. |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Waktu pembuatan permintaan refund. |
| `updatedAt` | `DateTime` | `@updatedAt` | Non-PII | Waktu pembaruan terakhir status refund. |

**Indexes `Refund`**: `@@index([paymentId])`.

---

## 3. Kamus Enumerasi

### 3.1 `PaymentStatus`

| Nilai Enum | Arti Bisnis | Sifat Status | Catatan Penggunaan Aktual |
|---|---|---|---|
| `UNPAID` | Default schema sebelum token Snap dibuat. | Awal | Jarang terlihat pasca-charge karena `createPayment` langsung meng-upsert ke `PENDING`. |
| `PENDING` | Tagihan aktif dibuat di Midtrans, menunggu pembayaran pembeli atau ulasan FDS `challenge`. | Aktif | Membolehkan re-entry idempoten selama `expiresAt > now()`. |
| `PAID` | Dana terkonfirmasi lunas (`settlement` atau `capture` + `accept`). | Terminal (Pay-In) | Guard atomic `notIn: ['PAID', 'REFUNDED']` mencegah transisi balik dari webhook. |
| `FAILED` | Pembayaran ditolak FDS (`deny`) atau dibatalkan (`cancel` / `DELETE /payments/:orderId`). | Final (Gagal) | Dapat memicu pembuatan tagihan baru jika order belum dibatalkan. |
| `EXPIRED` | Melewati `expiresAt` atau menerima status `expire` dari Midtrans. | Final (Kedaluwarsa) | Mengirim event `payment.expired`. |
| `REFUNDED` | Seluruh nominal `Payment.amount` telah habis dikembalikan melalui satu atau beberapa baris `Refund`. | Terminal (Refund Penuh) | Diatur oleh `PaymentRefundService` saat total ter-refund ≥ `payment.amount`. |

### 3.2 `RefundStatus`

| Nilai Enum | Arti Bisnis | Catatan Penggunaan Aktual |
|---|---|---|
| `PENDING` | Baris refund baru dikunci pada Fase 1 (`FOR UPDATE`) sebelum eksekusi eksternal. | Menghitung pemakaian kuota refund paralel agar tidak terjadi *over-refund*. |
| `PROCESSED` | Refund telah selesai dicatat (baik Direct Midtrans berhasil, VA ledger fallback, maupun *silent fallback* saat direct refund error). | Status akhir utama pada kode aktual saat ini. |
| `APPROVED` | Disediakan di skema untuk alur persetujuan refund multi-tahap di masa depan. | **Belum digunakan** di kode aktif saat ini. |
| `REJECTED` | Disediakan di skema untuk penolakan permintaan refund. | **Belum digunakan** di kode aktif saat ini. |
| `FAILED` | Disediakan di skema untuk pencatatan kegagalan permanen refund. | **Belum digunakan secara konsisten** karena direct refund error saat ini tetap jatuh ke `PROCESSED` (lihat [Security Backlog](../40-security/security-controls.md)). |

---

## 4. Konfigurasi Database Pool & Strategi Seeding

Konfigurasi koneksi dikelola oleh `PaymentPrismaService` (`src/modules/payment/repository/payment-prisma.service.ts`):

| Parameter | Variabel Lingkungan | Nilai Default | Penjelasan |
|---|---|---|---|
| **Database URL** | `PAYMENT_DATABASE_URL` | *(Wajib di `.env`)* | Mengarah ke database terisolasi PostgreSQL `larisin_payments`. |
| **Max Connections** | `DB_POOL_MAX_PAYMENT` | `3` | Dibatasi ketat melalui `createOptimizedPgPool({ moduleName: 'payment', defaultMax: 3 })` agar total koneksi seluruh modul monolith tetap ringan. |
| **Slow Query Logger** | `DB_SLOW_QUERY_THRESHOLD_MS` | `150` ms | Dipasang oleh `attachQueryPerformanceLogger(this, { moduleName: 'Payment' })` untuk menandai query lambat di log aplikasi. |
| **Graceful Shutdown** | — | Otomatis (`onModuleDestroy`) | Memanggil `closePrismaAndPool(this, this.pool, 'Payment')` saat proses berhenti agar koneksi tidak bocor. |
| **Seeding Policy** | — | **Zero-Pollution** | Tidak ada file seed yang mengisi data ke `larisin_payments` (lihat [ADR-0007](../90-decisions/ADR-0007-zero-pollution-seeding-for-payments.md)). |
