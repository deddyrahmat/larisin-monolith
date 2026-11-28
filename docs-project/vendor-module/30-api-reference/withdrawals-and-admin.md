---
title: API Reference — Penarikan Dana & Admin Withdrawal
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Fintech Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/controller/admin.withdrawal.controller.ts
  - src/modules/vendor/dto/withdrawal.dto.ts
  - src/modules/vendor/dto/admin-vendor-query.dto.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/notification/service/otp.service.ts
---

# API Reference: Penarikan Dana & Admin Withdrawal

Dokumen ini mencakup **11 endpoint** penarikan saldo penjual (*disbursement*) dari dua controller:

- `WithdrawalController` (`/api/v1/wallets/withdrawals`, 7 endpoint) — Pengiriman OTP penarikan, pengajuan penarikan 4 lapis, daftar penarikan toko, detail penarikan, pembatalan oleh penjual, serta endpoint approval/pending admin.
- `AdminWithdrawalController` (`/api/v1/admin/withdrawals`, 4 endpoint) — Panel Finance Admin untuk daftar seluruh penarikan, approval massal (`approve-all`), approval individual, dan penolakan beserta refund otomatis.

---

## Ringkasan 11 Endpoint

| # | Method | Path (`/api/v1/...`) | Controller | Guards & Permission | Rate Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `POST` | `/wallets/withdrawals/otp/send` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:request`, Tenant) | `transactional_write` (30/m) |
| 2 | `POST` | `/wallets/withdrawals` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:request`, Tenant) | `transactional_write` (30/m) |
| 3 | `GET` | `/wallets/withdrawals/admin/pending` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:approve`) | `public_read` (240/m) |
| 4 | `GET` | `/wallets/withdrawals/shop/:shopId` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:read`, Tenant) | `public_read` (240/m) |
| 5 | `GET` | `/wallets/withdrawals/:withdrawalId` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (tanpa `@RequirePermissions`) | `public_read` (240/m) |
| 6 | `PUT` | `/wallets/withdrawals/:withdrawalId/approve` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:approve`) | `transactional_write` (30/m) |
| 7 | `PUT` | `/wallets/withdrawals/:withdrawalId/cancel` | `WithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (cek owner di service) | `transactional_write` (30/m) |
| 8 | `GET` | `/admin/withdrawals` | `AdminWithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:approve`) | `public_read` (240/m) |
| 9 | `PUT` | `/admin/withdrawals/approve-all` | `AdminWithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:approve`) | `transactional_write` (30/m) |
| 10 | `PUT` | `/admin/withdrawals/:id/approve` | `AdminWithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:approve`) | `transactional_write` (30/m) |
| 11 | `PUT` | `/admin/withdrawals/:id/reject` | `AdminWithdrawalController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:withdrawal:approve`) | `transactional_write` (30/m) |

---

## Aturan Bisnis & Pengamanan 4 Lapis Penarikan Dana

1. **Lapis 1 — Verifikasi OTP (`OtpPurpose.WITHDRAWAL`)**: Kode 6 digit yang dikirim ke email pemilik toko (berlaku 5 menit, cooldown 60 detik, maks 5 req/jam, maks 5 percobaan salah → lockout 15 menit).
2. **Lapis 2 — Single Active Ticket**: Toko hanya boleh memiliki **1 tiket aktif** (`PENDING_REVIEW` atau `PROCESSING`) dalam satu waktu.
3. **Lapis 3 — Minimal Tarik, Buffer Balance & Limit Bulanan (Pessimistic Lock `FOR UPDATE`)**:
   - Minimal penarikan: **`Rp 100.000`** per transaksi.
   - Mandatory Buffer Balance: saldo aktif toko wajib menyisakan minimal **`Rp 600.000`**.
   - Limit Bulanan `BASIC`: maksimal **`Rp 5.000.000`**/bulan (`VERIFIED` tidak dibatasi).
   - Biaya Transfer Midtrans IRIS (`MIDTRANS_IRIS_DISBURSEMENT_FEE`, default **`Rp 5.000`**): ditanggung vendor (`netAmount = grossAmount - 5000`). Jika transfer gagal (`payout.failed`) atau ditolak admin, **100% `grossAmount`** dikembalikan ke `balance`.
4. **Lapis 4 — Routing Anti-Smurfing Harian**:
   - Akumulasi penarikan hari ini (`SUCCESS`, `PROCESSING`, `PENDING_REVIEW`) + pengajuan baru **`<= Rp 10.000.000`** → Jalur Ekspres: status langsung `PROCESSING` dan event `payout.initiate` langsung dikirim ke `PaymentModule` pasca-commit transaksi.
   - Akumulasi **`> Rp 10.000.000`** → Jalur Reguler: status `PENDING_REVIEW`, menunggu approval Finance Admin (SLA 1x24 jam).

---

## Bagian A: Endpoint Penjual (`WithdrawalController`)

### 1. Kirim OTP Penarikan (`POST /api/v1/wallets/withdrawals/otp/send`)

Mengirim kode OTP 6 digit (`OtpPurpose.WITHDRAWAL`) ke alamat email pemilik toko.

- **Permission**: `wallet:withdrawal:request` (`isTenantSpecific: true`)
- **Rate Limit**: `transactional_write` (30 req/menit) + cooldown OTP 60 detik & batas 5 req/jam di `OtpService`.
- **Request Body**: `{ "shopId": "<shopId>" }` (dibaca langsung via `@Body('shopId')`, tanpa DTO class).

```bash
curl -X POST "http://localhost:8010/api/v1/wallets/withdrawals/otp/send" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "shopId": "cm3abc1230001" }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "success": true,
    "identifier": "budi@example.com",
    "devOtp": "482910",
    "message": "Kode OTP otorisasi penarikan saldo telah dikirim ke email budi@example.com. Berlaku selama 5 menit."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:00:00.000Z",
    "path": "/api/v1/wallets/withdrawals/otp/send",
    "requestId": "req-wd-01",
    "durationMs": 42
  }
}
```

> [!NOTE] Field `devOtp`
> Properti `devOtp` hanya dikembalikan ketika `NODE_ENV !== 'production'` untuk mempermudah pengujian lokal/staging.

- **Error**: `404 NOT_FOUND` (shop tidak ada), `400 FORBIDDEN` (pemanggil bukan `shop.userId`), `400 OTP_COOLDOWN_ACTIVE`, `400 OTP_HOURLY_LIMIT_EXCEEDED`, `403 OTP_LOCKED`.

---

### 2. Ajukan Penarikan Dana (`POST /api/v1/wallets/withdrawals`)

Membuat tiket penarikan dana setelah memverifikasi OTP dan keempat lapis validasi finansial. Memindahkan nominal gross dari `balance` ke `frozenBalance` dan mencatat mutasi `DEBIT` pada `WalletTransaction` secara atomik.

- **Permission**: `wallet:withdrawal:request` (`isTenantSpecific: true`)
- **Rate Limit**: `transactional_write` (30 req/menit)

#### Request Body (`CreateWithdrawalDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `shopId` | `string` | Ya | `@IsString() @IsNotEmpty()`. |
| `amount` | `number` | Ya | `@Type(() => Number) @IsNotEmpty()`. Minimal `100000`. |
| `otpCode` | `string` | Ya | `@IsString() @IsNotEmpty() @Length(6, 6)`. |
| `shopBankAccountId` | `string` | Direkomendasikan | ID `ShopBankAccount` milik toko yang berstatus `READY` dan `isBlocked: false`. |
| `bankCode` / `bankName` | `string` | Legacy opsional | Fallback jika `shopBankAccountId` tidak dikirim. |
| `bankAccountNumber` / `accountNumber` | `string` | Legacy opsional | Fallback jika `shopBankAccountId` tidak dikirim. |
| `bankAccountName` / `accountName` | `string` | Legacy opsional | Fallback jika `shopBankAccountId` tidak dikirim. |

```bash
curl -X POST "http://localhost:8010/api/v1/wallets/withdrawals" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "shopId": "cm3abc1230001",
    "amount": 500000,
    "shopBankAccountId": "ba_01",
    "otpCode": "482910"
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Permintaan penarikan dana berhasil diproses.",
  "data": {
    "id": "wd_01",
    "walletId": "wal_01",
    "shopId": "cm3abc1230001",
    "amount": "500000",
    "status": "PROCESSING",
    "shopBankAccountId": "ba_01",
    "bankCode": "BCA",
    "bankAccountNumber": "1234567890",
    "bankAccountName": "Budi Santoso",
    "adminNotes": null,
    "processedAt": null,
    "processedBy": null,
    "proofUrl": null,
    "referenceNumber": null,
    "createdAt": "2026-11-24T09:01:00.000Z",
    "updatedAt": "2026-11-24T09:01:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:01:00.000Z",
    "path": "/api/v1/wallets/withdrawals",
    "requestId": "req-wd-02",
    "durationMs": 58
  }
}
```

- Jika masuk Jalur Reguler (`> Rp 10.000.000`), `status` bernilai `"PENDING_REVIEW"` dan `message` menjadi `"Permintaan diajukan. Menunggu verifikasi admin (SLA 1x24 Jam)."`.
- **Error**: `400 BAD_REQUEST` (OTP salah/kedaluwarsa, tiket aktif sudah ada, rekening tidak `READY`/diblokir, nominal `< Rp 100.000`, saldo `< Rp 600.000` atau melebihi `balance - 600000`, melebihi limit bulanan `BASIC`), `404 NOT_FOUND` (shop tidak ada), `404 WALLET_NOT_FOUND`.

---

### 3. Antrean Penarikan Pending Admin (`GET /api/v1/wallets/withdrawals/admin/pending`)

Mengembalikan array seluruh pengajuan berstatus `PENDING_REVIEW` atau `PENDING` (beserta relasi `shop`), diurutkan FIFO (`createdAt ASC`).

- **Permission**: `wallet:withdrawal:approve` (Global)

```bash
curl -X GET "http://localhost:8010/api/v1/wallets/withdrawals/admin/pending" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

Respons `200 OK` mengembalikan array `Withdrawal & { shop }` pada `data`.

---

### 4. Riwayat Penarikan Toko (`GET /api/v1/wallets/withdrawals/shop/:shopId`)

Mengembalikan riwayat penarikan milik suatu toko secara terpaginasi.

- **Permission**: `wallet:read` (`isTenantSpecific: true`)

#### Query Parameters (`VendorWithdrawalQueryDto`)

| Parameter | Tipe | Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Integer `>= 1`. |
| `limit` | `number` | `20` | Integer `1..100`. |
| `status` | `string` | — | `ALL` atau salah satu `WithdrawalStatus` (`PENDING`, `PENDING_REVIEW`, `APPROVED`, `PROCESSING`, `SUCCESS`, `REJECTED`, `CANCELLED`). |
| `search` | `string` | — | Pencarian pada `id`, `bankAccountNumber`, `bankAccountName`, `referenceNumber`, `adminNotes`. |
| `startDate` / `endDate` | `string` | — | ISO date string (`@IsDateString()`). |
| `sortBy` | `string` | `createdAt` | `createdAt`, `amount`, `status`. |
| `sortOrder` | `string` | `desc` | `asc`, `desc`, `ASC`, `DESC`. |

```bash
curl -X GET "http://localhost:8010/api/v1/wallets/withdrawals/shop/cm3abc1230001?page=1&limit=20&status=ALL" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK` mengembalikan `data: Withdrawal[]` dan `meta: { total, page, limit, totalPages, timestamp, path, requestId, durationMs }`.

---

### 5. Detail Penarikan Berdasarkan ID (`GET /api/v1/wallets/withdrawals/:withdrawalId`)

Mengembalikan detail satu record `Withdrawal` beserta relasi `wallet.shop`.

- **Guards**: `JwtAuthGuard`, `PermissionsGuard` (tanpa `@RequirePermissions` — lihat Implementation Note).

```bash
curl -X GET "http://localhost:8010/api/v1/wallets/withdrawals/wd_01" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

- **Error**: `404 NOT_FOUND` (`Withdrawal not found`).

---

### 6. Setujui Penarikan via Route Wallet (`PUT /api/v1/wallets/withdrawals/:withdrawalId/approve`)

Endpoint persetujuan admin yang mengubah status dari `PENDING_REVIEW` / `PROCESSING` menjadi `PROCESSING` dan memancarkan `payout.initiate` (nominal bersih `gross - Rp 5.000`) ke `PaymentModule`.

- **Permission**: `wallet:withdrawal:approve` (Global)
- **Request Body (`ApproveWithdrawalDto`)**: `actionType?` (`'AUTO' | 'MANUAL'`, default `'MANUAL'`), `referenceNumber?`, `proofUrl?`, `adminNotes?`, `adminId?`.

```bash
curl -X PUT "http://localhost:8010/api/v1/wallets/withdrawals/wd_01/approve" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "actionType": "AUTO",
    "adminNotes": "Terverifikasi tim finance"
  }'
```

Respons `200 OK` mengembalikan record `Withdrawal` terbaru (dengan `status: "PROCESSING"` dan `wallet.shop`).

---

### 7. Batalkan Penarikan oleh Penjual (`PUT /api/v1/wallets/withdrawals/:withdrawalId/cancel`)

Membatalkan pengajuan penarikan yang masih berstatus `PENDING_REVIEW`, mengembalikan dana 100% dari `frozenBalance` ke `balance`, dan mencatat entri `CREDIT` dengan `referenceId: "cancel-withdrawal-{withdrawalId}"`.

- **Guards**: `JwtAuthGuard`, `PermissionsGuard` (tanpa `@RequirePermissions`; pengecekan kepemilikan dilakukan di service: `withdrawal.wallet.shop.userId === req.user.userId`).

```bash
curl -X PUT "http://localhost:8010/api/v1/wallets/withdrawals/wd_01/cancel" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "wd_01",
    "status": "CANCELLED",
    "amount": "15000000"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:05:00.000Z",
    "path": "/api/v1/wallets/withdrawals/wd_01/cancel",
    "requestId": "req-wd-07",
    "durationMs": 23
  }
}
```

- **Error**: `404 NOT_FOUND`, `400 FORBIDDEN` (pemanggil bukan pemilik toko), `400 BAD_REQUEST` (status bukan `PENDING_REVIEW`).

---

## Bagian B: Endpoint Admin Finance (`AdminWithdrawalController`)

### 8. Daftar Seluruh Penarikan Admin (`GET /api/v1/admin/withdrawals`)

Mengambil daftar seluruh penarikan lintas-toko terpaginasi beserta relasi `shop`.

- **Permission**: `wallet:withdrawal:approve` (Global)
- **Query (`AdminWithdrawalQueryDto`)**: `page` (1), `limit` (20, max 100), `search` (maks 100 char: `id`, `bankAccountName`, `bankAccountNumber`, `bankCode`, `shop.name`), `status` (`ALL` atau `WithdrawalStatus`), `sortBy` (`amount | status | bankCode | createdAt | updatedAt`), `sortOrder` (`asc | desc`).

```bash
curl -X GET "http://localhost:8010/api/v1/admin/withdrawals?page=1&limit=20&status=PENDING_REVIEW&sortBy=createdAt&sortOrder=asc" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

Respons `200 OK` mengembalikan `data: Array<Withdrawal & { shop }>` dan `meta` paginasi.

---

### 9. Setujui Semua Penarikan Pending (`PUT /api/v1/admin/withdrawals/approve-all`)

Memproses persetujuan massal secara sekuensial terhadap seluruh penarikan berstatus `PENDING_REVIEW` atau `PENDING`, memicu `payout.initiate` untuk masing-masing tiket.

- **Permission**: `wallet:withdrawal:approve` (Global)

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/withdrawals/approve-all" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Berhasil menyetujui 2 pengajuan penarikan dana.",
  "data": [
    { "id": "wd_02", "status": "PROCESSING" },
    { "id": "wd_03", "status": "PROCESSING" }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:06:00.000Z",
    "path": "/api/v1/admin/withdrawals/approve-all",
    "requestId": "req-wd-09",
    "durationMs": 95
  }
}
```

---

### 10. Setujui Penarikan Individual (`PUT /api/v1/admin/withdrawals/:id/approve`)

Menyetujui satu tiket penarikan (`PENDING_REVIEW` atau `PROCESSING`) oleh Finance Admin dan memicu transfer Midtrans IRIS via `payout.initiate`.

- **Permission**: `wallet:withdrawal:approve` (Global)
- **Request Body (`ApproveWithdrawalDto`)**: `actionType?`, `referenceNumber?`, `proofUrl?`, `adminNotes?`, `adminId?`.

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/withdrawals/wd_01/approve" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "actionType": "AUTO",
    "referenceNumber": "FIN-20261124-001",
    "proofUrl": "https://cdn.larisin.com/storage/proofs/wd_01.png"
  }'
```

---

### 11. Tolak Penarikan Individual (`PUT /api/v1/admin/withdrawals/:id/reject`)

Menolak tiket penarikan berstatus `PENDING_REVIEW`, mengembalikan **100% nominal gross** dari `frozenBalance` ke `balance`, mencatat mutasi `CREDIT` (`referenceId: "reject-withdrawal-{id}"`), dan memancarkan event `vendor.withdrawal_failed`.

- **Permission**: `wallet:withdrawal:approve` (Global)
- **Request Body (`RejectWithdrawalDto`)**: `reason` (`@IsString() @IsNotEmpty()`, wajib), `adminId?` (opsional).

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/withdrawals/wd_01/reject" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "reason": "Nama pemilik rekening tidak sesuai dengan dokumen KYC."
  }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "wd_01",
    "status": "REJECTED",
    "processedBy": "adm_01",
    "processedAt": "2026-11-24T09:07:00.000Z",
    "adminNotes": "Nama pemilik rekening tidak sesuai dengan dokumen KYC."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:07:00.000Z",
    "path": "/api/v1/admin/withdrawals/wd_01/reject",
    "requestId": "req-wd-11",
    "durationMs": 33
  }
}
```

---

> [!WARNING] Implementation Note
> 1. **Parameter `shopId` Tanpa Validasi DTO pada `otp/send`**: `POST /wallets/withdrawals/otp/send` membaca `@Body('shopId') shopId: string` secara mentah tanpa class DTO; jika `shopId` tidak dikirim, Prisma melempar error atau gagal menemukan toko.
> 2. **Tanpa `@RequirePermissions` pada `GET :withdrawalId` dan `PUT :withdrawalId/cancel`**: Kedua route pada `WithdrawalController` tidak memiliki decorator `@RequirePermissions`, sehingga `PermissionsGuard` otomatis meloloskannya (`if (!requirements?.length) return true`). Khusus `GET /wallets/withdrawals/:withdrawalId`, tidak ada pengecekan kepemilikan sehingga pengguna terautentikasi mana pun yang mengetahui `withdrawalId` dapat melihat detail penarikan (termasuk nomor rekening).
> 3. **HTTP `400` dengan `error.code: "FORBIDDEN"`**: Pada `sendWithdrawalOtp` dan `cancelWithdrawal`, ketidakcocokan pemilik toko (`shop.userId !== requestingUserId`) melempar `new BadRequestAppException(..., ErrorCode.FORBIDDEN)` yang menghasilkan **HTTP `400 Bad Request`** dengan `error.code: "FORBIDDEN"`, bukan HTTP `403`.
> 4. **Staf `Keuangan Toko` vs Cek Owner**: Meskipun role `Keuangan Toko` memiliki izin `wallet:withdrawal:request`, `sendWithdrawalOtp` memverifikasi `shopDetail.userId === requestingUserId` (hanya pemilik toko), sementara `createWithdrawal` tidak mengecek siapa pemanggilnya setelah lolos `PermissionsGuard`.
> 5. **Field `count` di `approve-all`**: `approveAllPendingWithdrawals` mengembalikan `{ count, data, message }`, namun `ResponseInterceptor` hanya meneruskan `data` dan `message` sehingga field `count` tidak muncul di root JSON (klien dapat memakai `data.length`).
