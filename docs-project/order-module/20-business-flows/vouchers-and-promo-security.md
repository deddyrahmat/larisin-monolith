---
title: Siklus Hidup Voucher & Keamanan Promo (Vouchers & Promo Security)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/voucher.dto.ts
  - src/prisma/order/schema.prisma
  - scripts/seed/seed-order.ts
---

# Siklus Hidup Voucher & Keamanan Promo (Vouchers & Promo Security)

Dokumen ini menjelaskan seluruh siklus hidup voucher promo di `OrderModule`: mulai dari manajemen CRUD oleh Platform Admin (`startsAt`/`expiresAt`), mekanisme klaim pembeli (`POST /api/v1/vouchers/:id/claim`), evaluasi pratinjau keranjang melalui *Category Eligibility Engine* (`POST /api/v1/vouchers/validate`), penebusan atomik anti-*double-spending* saat checkout, akuntansi subsidi 100% ditanggung platform, perilaku *in-memory fallback*, hingga temuan keamanan (*implementation notes*) yang wajib dipahami pengembang.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mendorong konversi transaksi melalui promo potongan harga berbasis nominal (*fixed amount discount*) yang kuotanya terukur, dibatasi **1x klaim & 1x pemakaian per akun** (`@@unique([userId, voucherId])`), serta memiliki restriksi kategori produk otomatis tanpa merugikan pendapatan bersih (*Net Payout*) penjual.
- **Aktor Terlibat**:
  - **Platform Admin (`promotion:manage`)**: Membuat, mengubah, menonaktifkan, atau menghapus voucher (`POST/PUT/DELETE /api/v1/vouchers` beserta aliasnya).
  - **Customer (Pembeli)**: Melihat daftar voucher aktif, mengklaim voucher ke dompet vouchernya, memvalidasi kecocokan terhadap isi keranjang, dan menggunakannya saat checkout.
  - **Sistem (`VoucherController`, `ParentOrderService`, `PRODUCT_CONTRACT`)**: Menegakkan kelayakan masa berlaku, kategori produk, minimum belanja, dan atomisitas penebusan.
- **Prakondisi**:
  - Endpoint CRUD Admin diproteksi `JwtAuthGuard` + `PermissionsGuard` dengan `@RequirePermissions({ action: 'promotion:manage' })`.
  - Endpoint `GET /vouchers/my` dan `POST /vouchers/:id/claim` menggunakan `OptionalJwtAuthGuard` (untuk mencegah *Anti-Zombie Voucher* dan tetap mendukung fallback header/query — lihat *Implementation Note* di bawah).
  - Endpoint `GET /vouchers`, `GET /vouchers/:id`, dan `POST /vouchers/validate` bersifat publik (tanpa guard autentikasi).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Platform Admin
    actor Buyer as Customer
    participant Ctrl as VoucherController
    participant Svc as ParentOrderService
    participant Prod as PRODUCT_CONTRACT
    participant DB as OrderPrismaService (PostgreSQL)

    Note over Admin,DB: Fase 1 — Penerbitan Voucher oleh Admin
    Admin->>Ctrl: POST /api/v1/admin/vouchers (promotion:manage)
    Ctrl->>Svc: createVoucher(CreateVoucherDto)
    Svc->>Svc: Validasi startsAt < expiresAt & uppercase code
    Svc->>DB: voucher.create({ code, discountAmount, minPurchase, quota, startsAt, expiresAt })
    DB-->>Svc: Voucher
    Svc-->>Ctrl: Voucher DTO
    Ctrl-->>Admin: 201 Created

    Note over Buyer,DB: Fase 2 — Klaim Voucher oleh Pembeli
    Buyer->>Ctrl: POST /api/v1/vouchers/:id/claim
    Ctrl->>Svc: claimVoucher(userId, voucherId)
    Svc->>DB: BEGIN prisma.$transaction
    Svc->>DB: voucher.findUnique({ where: { id: voucherId } })
    Svc->>Svc: Cek isActive, startsAt <= now < expiresAt
    Svc->>DB: userVoucher.findUnique({ userId_voucherId })
    Svc->>DB: userVoucher.count({ where: { voucherId } }) < voucher.quota
    Svc->>DB: userVoucher.create({ userId, voucherId, isUsed: false })
    Svc->>DB: COMMIT prisma.$transaction
    Svc-->>Ctrl: { message, voucherId, discountAmount }
    Ctrl-->>Buyer: 201 Created

    Note over Buyer,DB: Fase 3 — Validasi Pratinjau Keranjang & Penebusan Saat Checkout
    Buyer->>Ctrl: POST /api/v1/vouchers/validate { voucherId, items, subtotal, userId }
    Ctrl->>Svc: validateVoucherForCart(body)
    Svc->>Prod: getProductsBatch(productIds)
    Svc->>Svc: validateVoucherEligibility (Category Eligibility Engine)
    Svc-->>Ctrl: { isEligible, discountAmount, qualifyingSubtotal, categoryDisplayName }
    Ctrl-->>Buyer: 200 OK
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Admin CRUD & Validasi Jadwal (`startsAt` / `expiresAt`)

- `CreateVoucherDto` memvalidasi:
  - `code`: regex `/^[A-Za-z0-9_-]+$/`, otomatis di-`trim().toUpperCase()` dan harus unik (`Voucher.code @unique`).
  - `discountAmount`: minimal **Rp 1.000** (`@Min(1000)`).
  - `minPurchase`: minimal Rp 0 (default `0`), `quota`: minimal 1 (default `100`).
  - `startsAt` (default `now`) dan `expiresAt` (default `now + 30 hari`): format ISO-8601, dengan aturan wajib `expiresAt.getTime() > startsAt.getTime()`.
- Daftar filter status pada `GET /api/v1/vouchers` (`VoucherQueryDto`):
  - `active`: `isActive = true`, `startsAt <= now`, `expiresAt > now` (default jika `includeAll`/`all` tidak diset).
  - `upcoming`: `startsAt > now`.
  - `expired`: `expiresAt <= now`.
  - `inactive`: `isActive = false`.
  - `all`: tanpa filter status/waktu.

### 3.2 Category Eligibility Engine (`getVoucherTargetCategory` & `validateVoucherEligibility`)

`ParentOrderService` mengevaluasi restriksi kategori voucher secara deterministik berdasarkan gabungan teks `voucher.code` dan `voucher.description` (huruf kecil), berurutan dari aturan paling spesifik:

| Prioritas | Pemicu pada `code` / `description` | `categoryDisplayName` | Cakupan Keyword & Pengecualian |
|---|---|---|---|
| **1** | `khusus aksesoris`, `hanya aksesoris`, atau kode mengandung `AKSESORIS` | `Aksesoris` | `aksesoris`, `accessory`, `kabel`, `charger`, `casing`, `powerbank`, `mouse`, `keyboard`, `tempered glass`, dll. |
| **2** | `khusus smart home`, `hanya smart home`, atau kode `SMARTHOME` | `Smart Home` | `smart home`, `smarthome`, `iot`, `cctv`, `ip cam`, `lampu pintar`, `smart plug`, `bardi`, dll. |
| **3** | `khusus audio`, `hanya audio`, atau kode `AUDIO` | `Audio & Sound` | `audio`, `speaker`, `headphone`, `headset`, `tws`, `earphone`, `soundbar`, `airpods`, `iem`. |
| **4** | `khusus laptop`, `khusus komputer`, atau kode `LAPTOP` | `Komputer & Laptop` | `laptop`, `komputer`, `pc`, `macbook`, `desktop`, `asus`, `lenovo`, `thinkpad`, `rog`, dll. |
| **5** | `gadget`, `elektronik`, `smartphone`, `handphone`, atau kode `GADGET` | `Gadget & Elektronik` | Mencakup seluruh ekosistem elektronik/gadget + brand hardware, **mengecualikan** (`excludedCategories`) fashion, makanan/kuliner, kecantikan/skincare, mebel/furnitur, olahraga-fitness. |
| **6 (Default)** | Tidak cocok aturan di atas | `Semua Produk` | `hasRestriction: false` — berlaku *platform-wide* untuk seluruh subtotal keranjang. |

Aturan perhitungan diskon:

1. `qualifyingSubtotal` hanya menjumlahkan `price × quantity` dari item yang lolos pencocokan kategori (dan tidak masuk `excludedCategories`).
2. Jika `hasRestriction === true` dan `matchedItemCount === 0`, voucher ditolak.
3. Jika `qualifyingSubtotal < minPurchase`, voucher ditolak dengan informasi selisih kekurangan (`shortfall = minPurchase - qualifyingSubtotal`).
4. Besaran potongan akhir: `discountAmount = Decimal.min(voucher.discountAmount, qualifyingSubtotal)` sehingga diskon tidak pernah melebihi nilai barang yang memenuhi syarat.

### 3.3 Subsidi 100% Ditanggung Platform (*100% Platform-Funded Subsidy*)

Seluruh voucher yang dikelola `OrderModule` adalah **voucher subsidi platform**. Konsekuensi akuntansinya:

- **Pembeli membayar**: `BuyerPaid = max(0, Subtotal + ShippingCost - AllocatedDiscount)`.
- **Penjual menerima**: `NetPayout = Subtotal + ShippingCost - AdminFee` (potongan voucher **tidak** mengurangi dompet penjual).
- **Pembatalan pesanan dengan voucher**: Jika seluruh `SubOrder` dalam `ParentOrder` dibatalkan sebelum dibayar (`PENDING`), voucher dikembalikan (`UserVoucher.isUsed = false`). Jika dibatalkan setelah dibayar, refund pembeli dihitung secara proporsional terhadap uang riil yang dibayarkan pembeli (lihat [Cancellation & Closed-Loop Refund](./cancellation-and-closed-loop-refund.md)).

### 3.4 Anti-Zombie Voucher & In-Memory Fallback

- **Anti-Zombie Voucher**: `GET /vouchers/my` secara default (`includeUsed=false`) hanya mengembalikan `UserVoucher` dengan `isUsed = false`, `voucher.isActive = true`, `startsAt <= now`, dan `expiresAt > now`. Pada `validateVoucherForCart()`, jika `userId` disertakan dan `UserVoucher.isUsed === true`, sistem segera mengembalikan `{ isEligible: false, isUsed: true }`.
- **In-Memory Fallback (`inMemoryVouchers` & `inMemoryUserVouchers`)**: `ParentOrderService` menyimpan 2 voucher *hardcoded* (`GADGETON50K` dan `PROMO100K`) di memori proses. Apabila tabel `vouchers` kosong atau query database mengalami kegagalan, `getActiveVouchers()`, `createVoucher()`, `updateVoucher()`, `deleteVoucher()`, `claimVoucher()`, dan `getUserClaimedVouchers()` secara otomatis *fallback* ke array in-memory (yang bersifat non-persisten antar-restart dan tidak tersinkronisasi antar-instance).

> [!WARNING] Implementation Note
> Ditemukan beberapa celah keamanan dan *bug routing* pada `VoucherController` dan `ParentOrderService` saat ini yang **wajib** diperhatikan:
> 1. **Route Shadowing — `/:id` Dideklarasikan Sebelum `/my`**: Di `src/modules/order/controller/voucher.controller.ts`, handler `@Get(['vouchers/:id', ...])` berada pada baris 38–48, sedangkan `@Get(['vouchers/my', ...])` berada di baris 105–130. Pada Fastify/NestJS router, rute parametrik `vouchers/:id` berpotensi menangkap request `GET /api/v1/vouchers/my` sebagai `id = "my"` (sehingga memanggil `getVoucherById("my")` → `404 Not Found`) apabila router tidak memprioritaskan segmen statis atau saat urutan pendaftaran dievaluasi. Pindahkan handler `vouchers/my` **di atas** `vouchers/:id`.
> 2. **Untrusted `userId` Fallback pada `OptionalJwtAuthGuard`**: Pada `getMyVouchers()` dan `claimVoucher()`, kode mengekstrak `userId` dengan urutan `req.user?.id || req.user?.userId || queryUserId || bodyUserId || req.headers['x-user-id']`. Ketika klien tidak mengirim JWT, siapa pun dapat menyamar (*impersonate*) sebagai pengguna lain hanya dengan mengirim query `?userId=...`, body `{ "userId": "..." }`, atau header `x-user-id` untuk mengintip daftar voucher atau menghabiskan jatah klaim pengguna lain! Kedua endpoint ini seharusnya menggunakan `JwtAuthGuard` murni tanpa fallback input klien.
> 3. **Double Prefix `api/...`**: `VoucherController` mendaftarkan alias seperti `'api/vouchers'` sementara aplikasi sudah memiliki global prefix `/api/v1`, menghasilkan rute ganda `/api/v1/api/vouchers`.
> 4. **Tidak Ada DTO Validation pada `POST /vouchers/validate`**: Handler `validateVoucher(@Body() body: any)` tidak memiliki class DTO tervalidasi; payload `items` dan `subtotal` diterima langsung dari klien (sehingga hasil `/validate` hanyalah *preview* UI; validasi otoritatif tetap dijalankan ulang di `createParentOrder()`).
> 5. **Tidak Ada `SELECT ... FOR UPDATE` pada `claimVoucher()`**: Pemeriksaan kuota menggunakan `tx.userVoucher.count({ where: { voucherId } })` di dalam `$transaction` tanpa mengunci baris `Voucher` (`FOR UPDATE`). Pada skenario *flash voucher*, klaim konkuren dapat melampaui `voucher.quota` (*over-claiming*).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Admin membuat voucher dengan `expiresAt <= startsAt` atau kode duplikat | Ditolak `createVoucher()` dengan `BadRequestException` | `400 BAD_REQUEST` | Tidak ada baris voucher tercipta |
| Pembeli mengklaim voucher yang belum dimulai (`startsAt > now`) atau sudah kedaluwarsa | Ditolak dengan pesan tanggal WIB atau kedaluwarsa | `400 BAD_REQUEST` | Tidak ada baris `UserVoucher` tercipta |
| Pembeli mengklaim voucher yang sama kedua kalinya | Ditolak pengecekan `existingClaim` (dan dijaga constraint `@@unique([userId, voucherId])`) | `400 BAD_REQUEST` | Tidak ada klaim ganda per akun |
| Pembeli memakai voucher kategori `Gadget & Elektronik` untuk produk fashion/kuliner | Ditolak `validateVoucherEligibility()` karena masuk `excludedCategories` / `matchedItemCount === 0` | `400 BAD_REQUEST` (di checkout) / `200 OK` dengan `isEligible: false` (di `/validate`) | Diskon tidak diterapkan |
| Database PostgreSQL tidak dapat diakses saat klaim/baca voucher | Exception ditangkap; service fallback ke `inMemoryVouchers` / `inMemoryUserVouchers` | `200 OK` / `201 Created` | Data tersimpan sementara di RAM proses dan hilang saat server restart |
| Rate limit `/vouchers` terlampaui | `ApiRateLimitGuard` menerapkan profil `transactional_write` (`30 req/menit`) | `429 TOO_MANY_REQUESTS` + `Retry-After` | Request ditolak tanpa menyentuh DB |

---

## 5. Concurrency & Race Conditions

1. **Over-Claiming Kuota Voucher (`claimVoucher`)**:
   - Karena PostgreSQL memakai isolasi default `READ COMMITTED` dan `claimVoucher()` tidak mengeksekusi `SELECT * FROM vouchers WHERE id = $1 FOR UPDATE`, jika kuota tersisa 1 dan 10 pengguna mengklik *"Klaim"* secara bersamaan, beberapa transaksi dapat sama-sama membaca `claimCount = 99 < 100` lalu berhasil menyisipkan `UserVoucher`, melampaui `quota = 100`.
   - **Solusi Rekomendasi**: Tambahkan row-level lock `SELECT id, quota FROM vouchers WHERE id = $1 FOR UPDATE` di awal transaksi atau gunakan kolom counter `claimedCount` dengan atomic conditional update (`UPDATE vouchers SET claimed_count = claimed_count + 1 WHERE id = $1 AND claimed_count < quota`).
2. **Duplicate Claim oleh Satu Pengguna yang Sama**:
   - Aman di level database berkat constraint `@@unique([userId, voucherId])` pada tabel `user_vouchers`.
3. **Double-Spending Saat Checkout Paralel**:
   - Aman di level database berkat conditional update `tx.userVoucher.updateMany({ where: { id, isUsed: false }, data: { isUsed: true } })` di dalam `createParentOrder()`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Model `Voucher` menyediakan kolom `createdByUserId` dan `updatedByUserId`, namun `createVoucher()` dan `updateVoucher()` di `ParentOrderService` saat ini **belum** mengisi kedua kolom tersebut dari `req.user.id`.
- **Domain Events**: Operasi CRUD dan klaim voucher **tidak** memancarkan domain event `EventEmitter2`.
- **Sinyal Monitoring**:
  - Warning log `[Voucher] Database query failed` atau `[Voucher Claim] DB transaction failed` menandakan sistem sedang beroperasi dalam mode *in-memory fallback* (harus segera ditangani karena berisiko ketidakkonsistenan data).
  - Pantau rasio `claimedCount > quota` di tabel `user_vouchers` untuk mendeteksi insiden *over-claiming* selama kampanye promo.

---

## 7. Referensi Silang

- Penggunaan voucher saat checkout: [Multi-Store Split Checkout](./multi-store-split-checkout.md)
- Pengembalian voucher & refund proporsional saat batal: [Cancellation & Closed-Loop Refund](./cancellation-and-closed-loop-refund.md)
- Skema tabel `Voucher` & `UserVoucher`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Katalog izin RBAC (`promotion:manage`): [Permission Catalog](../40-security/permission-catalog.md)
- Referensi API Voucher & Order: [API Reference Overview](../30-api-reference/README.md)
