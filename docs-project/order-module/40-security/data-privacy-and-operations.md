---
title: Privasi Data (UU PDP), Observability & Production Runbooks
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/repository/order-prisma.service.ts
  - src/modules/order/service/settings.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - .env.example
---

# Privasi Data (UU PDP), Observability & Production Runbooks

Dokumen ini merupakan panduan operasional dan kepatuhan untuk SRE, Finance Ops, dan Backend Engineer yang mengoperasikan `OrderModule` di lingkungan Staging dan Production. Cakupan meliputi inventarisasi PII sesuai **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, konfigurasi *connection pool* & *observability*, serta **4 Production Runbooks** untuk insiden transaksi kritis.

## 1. Kepatuhan UU PDP (UU No. 27/2022) & Matriks PII

`OrderModule` menyimpan *snapshot* data pribadi pembeli pada saat checkout agar invoice dan bukti pengiriman tetap utuh meskipun pengguna mengubah alamat atau profil di `UserModule` di kemudian hari.

### 1.1 Matriks Inventarisasi Data Pribadi (PII)

| Tabel DB (`larisin_orders`) | Kolom PII / Sensitif | Kategori UU PDP | Tujuan Pemrosesan (Dasar Hukum) | Masa Retensi & Kebijakan Anonimisasi |
| --- | --- | --- | --- | --- |
| `parent_orders` | `customerName`, `customerEmail`, `shippingAddressStreet`, `shippingAddressCity`, `shippingAddressCityCode`, `shippingAddressProvince`, `shippingAddressPostalCode`, `shippingAddressPhone` | Data Pribadi Umum (Identitas & Kontak Pengiriman) | Pelaksanaan perjanjian jual-beli, penerbitan invoice, dan pengiriman barang fisik oleh kurir | Wajib disimpan minimal **5 tahun** untuk kepatuhan pembukuan fiskal/pajak & sengketa transaksi; saat permintaan hak hapus akun (*Right to Erasure*), **JANGAN** `DELETE` baris `parent_orders` — lakukan **pseudonimisasi/anonimisasi kolom PII** menjadi `"[REDACTED]"` sambil mempertahankan angka finansial (`subtotal`, `totalShippingCost`, `totalAdminFee`, `discountAmount`, `totalAmount`) dan `id` invoice |
| `sub_order_disputes` | `evidenceImageUrls` (URL foto kemasan/barang), `evidenceVideoUrl` (URL video unboxing), `buyerNote`, `reasonDescription`, `sellerCounterProofUrls`, `returnTrackingNumber` | Data Pribadi Umum & Media Bukti (berpotensi memuat wajah/label alamat pada paket) | Penyelesaian sengketa, arbitrase admin, dan pencegahan *fraud* retur | Simpan media bukti di File Gateway/MinIO selama **180 hari** setelah status dispute mencapai terminal (`RESOLVED_REFUNDED`, `RESOLVED_REJECTED`, `CANCELLED_BY_BUYER`), kemudian jadwalkan *lifecycle purge* objek media di bucket sambil menyimpan metadata keputusan arbitrase (`status`, `refundAmount`, `arbitratedBy`, `arbitratedAt`) |
| `Order` *(Legacy)* | `customerName`, `customerEmail`, `shippingAddressStreet`, `shippingAddressCity`, `shippingAddressProvince`, `shippingAddressPostalCode`, `shippingAddressPhone` | Data Pribadi Umum | Kompatibilitas histori pesanan *single-vendor* lama | Ikuti kebijakan retensi 5 tahun yang sama dengan `parent_orders`; bekukan penulisan baru dan anonimkan kolom PII pada permintaan penghapusan akun |
| `sub_orders` | `userId`, `trackingNumber`, `cancelNote`, `processedByUserId`, `shippedByUserId`, `cancelledByUserId` | Data Relasional & Jejak Audit Internal | Pelacakan logistik dan audit akuntabilitas staf toko | Dipertahankan selama masa retensi pembukuan (5 tahun); `cancelNote` dianonimkan jika mengandung nomor telepon/rekening yang ditulis manual |

### 1.2 Kebijakan Redaksi Log (*Log Redaction Policy*)

> [!WARNING] Implementation Note — Risiko Kebocoran PII pada Slow Query Logger
> Berdasarkan `src/core/database/prisma-client.factory.ts` (baris 29–35), ketika durasi query Prisma mencapai `DB_SLOW_QUERY_THRESHOLD_MS` (default `150ms`), sistem mencetak:
>
> ```text
> [SLOW QUERY - Order] <duration>ms Target: postgres
> Query: <SQL>
> Params: <e.params>
> ```
>
> Karena `e.params` berisi nilai parameter *binding* query (termasuk `customerEmail`, `shippingAddressPhone`, dan `shippingAddressStreet` pada query `INSERT`/`UPDATE` `parent_orders`), tim Ops **wajib**:
>
> 1. Memastikan `DEBUG_QUERIES=false` di seluruh lingkungan non-lokal (`Staging` & `Production`).
> 2. Menerapkan *log-shipper redaction filter* (FluentBit/Vector/Cloud Logging) untuk menyamarkan pola email, nomor HP `+62`/`08`, dan blok `Params:` sebelum diteruskan ke agregator log terpusat.
> 3. Menghindari pencetakan objek `parentOrder` mentah atau `req.body` pada `logger.log`/`logger.error` saat menangani checkout atau dispute.

---

## 2. Observability, Connection Pool, SLI/SLO & Alerting

### 2.1 Konfigurasi Runtime & Connection Pool (`larisin_orders`)

Diverifikasi dari `src/modules/order/repository/order-prisma.service.ts`, `src/core/database/database-pool.helper.ts`, `src/core/interceptors/ResponseInterceptor.ts`, dan `.env.example`:

| Parameter / Sinyal | Nilai Aktual / Default | Sumber Kode | Keterangan Operasional |
| --- | --- | --- | --- |
| `ORDER_DATABASE_URL` | `postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public` | `.env.example` L15 | Database PostgreSQL khusus `OrderModule` (isolasi penuh dari DB modul lain) |
| `DB_POOL_MAX_ORDER` | `3` (fallback `DB_POOL_MAX_DEFAULT=2` atau `defaultMax: 3`) | `order-prisma.service.ts` L22 | Maksimal koneksi aktif per instance Node.js ke `larisin_orders`; naikkan ke `10–15` pada produksi bertrafik tinggi |
| `DB_POOL_MIN_DEFAULT` | `1` (warm standby) | `database-pool.helper.ts` L44 | Menghindari latensi *cold-start* handshake TCP/TLS (~200 ms) |
| `DB_POOL_IDLE_TIMEOUT_MS` | `30000` ms | `database-pool.helper.ts` L48 | Menutup koneksi idle setelah 30 detik |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` ms | `database-pool.helper.ts` L51 | Batas tunggu akuisisi slot pool sebelum gagal |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` ms (fallback `200` ms di factory) | `.env.example` L41, `prisma-client.factory.ts` L20 | Memicu log `[SLOW QUERY - Order]` |
| Response Trace Headers | `x-trace-id` & `x-response-time` | `ResponseInterceptor.ts` L60 & L91 | Disematkan otomatis pada setiap respons HTTP JSON (korelasi lintas layanan & pelacakan latensi) |
| Slow HTTP Request Log | `[SLOW REQUEST] <METHOD> <URL> <duration>ms (TraceID: ...)` | `ResponseInterceptor.ts` L95–100 | Dicetak otomatis untuk setiap request HTTP dengan durasi `>= 1000ms` |
| Redis Cache Key | `platform:settings:global` (TTL `300` detik) | `settings.service.ts` L13–14 | Satu-satunya key Redis domain milik `OrderModule`; diinvalidasi saat `PUT /api/v1/admin/settings` |

### 2.2 Target SLI / SLO & Matriks Alerting

| Kategori | Indikator (SLI) | Target SLO | Kondisi Pemicu Alert (Threshold) | Prioritas & Aksi Awal |
| --- | --- | --- | --- | --- |
| **Checkout Availability** | Rasio HTTP `2xx`/`4xx` valid vs `5xx` pada `POST /api/v1/orders/parent` | `>= 99.9%` | Error `5xx` > 1% selama 5 menit | Cek koneksi `larisin_orders`, timeout `PRODUCT_CONTRACT`/`VENDOR_CONTRACT`, dan pool exhaustion |
| **Checkout Latency** | p95 `x-response-time` pada `POST /api/v1/orders/parent` | `< 600 ms` | Lonjakan log `[SLOW REQUEST]` (`>= 1000ms`) > 10/menit | Inspeksi `[SLOW QUERY - Order]` dan waktu respons kontrak vendor/produk |
| **Payment Sync Integrity** | Jumlah `parent_orders` berstatus `PENDING` > 5 menit setelah transaksi Midtrans `SETTLEMENT` | `0` order | `>= 1` order *stuck* `PENDING` meski `payments.status = 'PAID'` | Jalankan **Runbook A** (Active Reconcile / `mark-paid`) |
| **Escrow Settlement Reliability** | Kegagalan handler `suborder.completed` pada `VendorEventHandler` | `0` gagal | Muncul log `[SubOrderCompleted] GAGAL kredit wallet` atau `[SubOrderCompleted] Dompet tidak ditemukan` | Cek `SellerWallet` toko & jalankan **Runbook D** |
| **Report Query Performance** | Durasi query `$queryRaw` pada `/admin/reports/*` & `/shops/:shopId/reports/*` | p95 `< 800 ms` | Muncul `[SLOW QUERY - Order]` > `1500 ms` berulang pada query agregasi laporan | Periksa rentang tanggal filter, batasan `LIMIT 5000` ekspor, dan indeks `sub_orders(status, paymentStatus, createdAt)` |
| **Dispute SLA Backlog** | Jumlah `sub_order_disputes` berstatus `PENDING_SELLER_REVIEW` dengan `sellerResponseDeadline < NOW()` | `0` tertunggak > 1 jam | `COUNT(*) > 0` selama > 1 jam karena tidak ada `@Cron` | Jalankan **Runbook B** |

---

## 3. Production Runbooks (4 Skenario Insiden Kritis)

### Runbook A: Pembayaran Sukses di Midtrans, Tetapi Order Masih `PENDING`

**Gejala**: Pembeli melampirkan bukti bayar sukses (Midtrans status `settlement` / `capture`), atau tabel `payments` di DB `larisin_payments` sudah berstatus `PAID`, namun `parent_orders.status` dan `sub_orders.status` di DB `larisin_orders` masih `PENDING` / `UNPAID`.

**Akar Penyebab Umum**:

- Event `payment.success` gagal diproses oleh `OrderEventHandler` (`src/modules/order/service/order-event.handler.ts`) karena restart proses saat *in-flight* atau error sementara pada koneksi DB `larisin_orders`.
- Webhook Midtrans belum masuk ke server (misal kendala jaringan / URL callback).

**Langkah Pemulihan**:

1. **Verifikasi status di DB `larisin_orders`** (read-only):

```sql
SELECT id, "userId", status, "paymentStatus", "totalAmount", "createdAt", "updatedAt"
FROM parent_orders
WHERE id = '<PARENT_ORDER_ID>';

SELECT id, "shopId", status, "paymentStatus", subtotal, "shippingCost"
FROM sub_orders
WHERE "parentOrderId" = '<PARENT_ORDER_ID>';
```

2. **Pastikan pembayaran benar-benar lunas di Midtrans / `PaymentModule`** terlebih dahulu (gunakan endpoint *active reconcile* status pembayaran di `PaymentModule` atau verifikasi di Dashboard Midtrans). **Dilarang** menandai lunas sebelum status settlement terkonfirmasi.
3. **Cek syarat keamanan sebelum eksekusi `mark-paid`**: pastikan langkah 1 menunjukkan `parent_orders.paymentStatus != 'PAID'` dan belum ada `SubOrder` yang sudah diproses toko.

> [!WARNING] Implementation Note — `markParentOrderAsPaid` Belum Idempoten
> Pada kode saat ini (`parent-order.service.ts` L4279–4318), `POST /api/v1/orders/parent/:parentOrderId/mark-paid` **tidak mengecek** apakah order sudah berstatus `PAID` atau sudah maju ke `PROCESSING`/`PACKED`. Menjalankan endpoint ini pada order yang sudah diproses akan menimpa status `SubOrder` aktif kembali ke `PAID` dan memancarkan ulang event `order.paid`.

4. **Eksekusi rekonsiliasi manual via endpoint berizin `order:mark_paid`**:

```bash
curl -X POST "https://<API_HOST>/api/v1/orders/parent/<PARENT_ORDER_ID>/mark-paid" \
  -H "Authorization: Bearer <SUPER_ADMIN_JWT>" \
  -H "Content-Type: application/json"
```

5. **Verifikasi pasca-aksi**: Pastikan `parent_orders.status = 'PAID'`, seluruh `sub_orders` aktif berstatus `PAID`, dan log mencatat publikasi event `order.paid` untuk tiap toko.

---

### Runbook B: Dispute SLA 3x24 Jam Tidak Tereksekusi Otomatis

**Gejala**: Pembeli melaporkan bahwa komplainnya sudah melewati tenggat waktu respons penjual (`sellerResponseDeadline` = 3x24 jam sejak pengajuan), tetapi status komplain masih `PENDING_SELLER_REVIEW` dan `SubOrder` masih `RETURN_REQUESTED`.

**Akar Penyebab (Arsitektur Aktual)**:

`OrderModule` saat ini memiliki **0 `@Cron` scheduler**. Fungsi `ParentOrderService.evaluateExpiredDisputes()` (baris 4912–4945) hanya dipicu secara **lazy** (tidak terjamin) saat ada permintaan ke `GET /api/v1/shops/:shopId/orders` (`parent-order.service.ts` baris 2381). Jika penjual toko tidak membuka halaman daftar pesanan sama sekali, evaluasi otomatis tidak akan pernah berjalan.

**Langkah Pemulihan**:

1. **Identifikasi seluruh sengketa yang telah melewati tenggat SLA**:

```sql
SELECT d.id, d."subOrderId", d."shopId", d."solutionType", d."refundAmount", d."sellerResponseDeadline", s.status AS sub_order_status
FROM sub_order_disputes d
JOIN sub_orders s ON s.id = d."subOrderId"
WHERE d.status = 'PENDING_SELLER_REVIEW'
  AND d."sellerResponseDeadline" <= NOW()
ORDER BY d."sellerResponseDeadline" ASC;
```

2. **Pemicuan aman untuk mengeksekusi putusan otomatis**:
   - **Opsi 1 (Disarankan — Putusan Arbitrase Resmi Admin dengan Audit Trail)**: Untuk setiap `subOrderId` yang telah melewati SLA dan tidak direspons penjual, tim CS/Admin (`order:manage_all`) mengeksekusi endpoint arbitrase dengan catatan SLA timeout:

```bash
curl -X POST "https://<API_HOST>/api/v1/admin/orders/suborder/<SUB_ORDER_ID>/dispute/mediate" \
  -H "Authorization: Bearer <ADMIN_JWT>" \
  -H "Content-Type: application/json" \
  -d '{
    "winner": "BUYER",
    "notes": "Auto-escalation SLA 3x24 jam: penjual tidak merespons hingga melewati sellerResponseDeadline."
  }'
```

   - **Opsi 2 (Memicu `evaluateExpiredDisputes()` secara langsung di staging/dev)**: Mengakses `GET /api/v1/shops/:shopId/orders` dengan akun vendor toko mana pun akan menjalankan `this.evaluateExpiredDisputes()` secara global untuk seluruh dispute yang kedaluwarsa (perhatikan: akun Admin Platform diblokir oleh Strict Portal Segregation dari `/shops/:shopId/*`, sehingga Opsi 1 adalah jalur produksi yang tepat bagi Admin).
3. **Verifikasi**: Pastikan `sub_order_disputes.status` berpindah ke `RESOLVED_REFUNDED` (atau `SELLER_APPROVED` jika `RETURN_AND_REFUND` via Opsi 2) dan event `suborder.cancelled_refund_required` memicu refund di `PaymentModule`.

---

### Runbook C: Recovery Voucher Terkunci (`isUsed = true`) / Kuota Tidak Sinkron & Cache `platform:settings:global`

**Gejala**:

- **Kasus C1**: Pembeli mengeluhkan voucher promo sudah berstatus terpakai (`isUsed = true`) padahal pembayaran pesanan gagal/kadaluarsa atau dibatalkan oleh penjual (`vendorCancelSubOrder` saat ini tidak memulihkan `user_vouchers.isUsed`, berbeda dari `cancelSubOrder`).
- **Kasus C2**: Admin sudah mengubah tarif komisi (`commissionRate`) atau kuota staf di `PlatformSettings`, tetapi modul lain (`VendorModule` / `OrderModule`) masih membaca nilai lama.

**Langkah Pemulihan**:

1. **Kasus C1 — Audit & Pemulihan `user_vouchers` Terkunci**:

```sql
-- 1. Verifikasi apakah ParentOrder yang memakai voucher tersebut benar-benar CANCELLED / EXPIRED
SELECT po.id AS parent_order_id, po."userId", po."voucherId", po.status, po."paymentStatus", uv.id AS user_voucher_id, uv."isUsed"
FROM parent_orders po
JOIN user_vouchers uv ON uv."voucherId" = po."voucherId" AND uv."userId" = po."userId"
WHERE po.id = '<PARENT_ORDER_ID>';

-- 2. HANYA jika po.status = 'CANCELLED' dan po."paymentStatus" IN ('UNPAID', 'FAILED', 'EXPIRED', 'REFUNDED'):
UPDATE user_vouchers
SET "isUsed" = false, "updatedAt" = NOW()
WHERE id = '<USER_VOUCHER_ID>'
  AND "isUsed" = true;
```

2. **Kasus C1 — Audit Kuota Klaim Voucher**:

```sql
SELECT v.id, v.code, v.quota, COUNT(uv.id) AS total_claimed,
       COUNT(uv.id) FILTER (WHERE uv."isUsed" = true) AS total_used
FROM vouchers v
LEFT JOIN user_vouchers uv ON uv."voucherId" = v.id
WHERE v.code = '<VOUCHER_CODE>'
GROUP BY v.id;
```

   Jika `total_claimed > quota` akibat *race condition* tanpa `SELECT FOR UPDATE`, koordinasikan dengan tim Promo/Finance apakah kuota akan disesuaikan (`PUT /api/v1/vouchers/:id`) atau voucher dinonaktifkan (`isActive: false`).

3. **Kasus C2 — Flush Cache `platform:settings:global` di Redis**:
   `SettingsService.updateSettings()` otomatis menghapus kunci `platform:settings:global` (TTL 300 detik). Jika perubahan dilakukan langsung di DB atau Redis sempat terputus saat invalidasi, bersihkan manual:

```bash
redis-cli -h <REDIS_HOST> -p 6379 DEL platform:settings:global
```

   Lalu panggil `GET /api/v1/admin/settings` dengan token berizin `setting:manage` untuk memuat ulang cache dari DB.

---

### Runbook D: Audit Rekonsiliasi Selisih GMV `sub_orders` vs Ledger `SellerWallet`

**Gejala**: Tim Finance mendeteksi selisih antara total pendapatan bersih penjual pada laporan `OrderModule` (`sub_orders` berstatus `COMPLETED`) dengan total kredit penjualan pada `SellerWallet` / mutasi transaksi dompet di DB `larisin_vendors`.

**Formula Acuan (SSOT)**:

- **Total GMV Sah (`sub_orders`)** = `SUM(subtotal + shippingCost)` untuk `paymentStatus = 'PAID' AND status NOT IN ('CANCELLED', 'RETURNED')` = `CompletedGross + EscrowGross`.
- **Net Payout Penjual per SubOrder `COMPLETED`** = `subtotal + shippingCost - adminFeeAmount` (diskon voucher platform **tidak** mengurangi *net payout*).

**Langkah Audit & Rekonsiliasi**:

1. **Ekstrak daftar `SubOrder` `COMPLETED` per toko pada rentang tanggal audit (DB `larisin_orders`)**:

```sql
SELECT
  id AS sub_order_id,
  "shopId",
  subtotal,
  "shippingCost",
  "adminFeePercent",
  "adminFeeAmount",
  (subtotal + "shippingCost" - "adminFeeAmount") AS expected_net_payout,
  "updatedAt" AS completed_at
FROM sub_orders
WHERE status = 'COMPLETED'
  AND "paymentStatus" = 'PAID'
  AND "updatedAt" BETWEEN '2026-11-01 00:00:00+07' AND '2026-11-30 23:59:59+07'
ORDER BY "updatedAt" ASC;
```

2. **Bandingkan `sub_order_id` terhadap tabel mutasi dompet (`wallet_transactions`) di DB `larisin_vendors`** berdasarkan `referenceId = sub_order_id`:
   - **Kasus Missing Credit** (`sub_order_id` ada di `larisin_orders` dengan status `COMPLETED`, tetapi belum ada mutasi kredit di `larisin_vendors`): Periksa log aplikasi untuk `[SubOrderCompleted] GAGAL kredit wallet` atau `[SubOrderCompleted] Dompet tidak ditemukan`. Setelah memastikan `SellerWallet` toko eksis, lakukan penyesuaian kredit melalui prosedur resmi Finance Ops di `VendorModule` dengan mencantumkan `referenceId = sub_order_id` sebagai kunci idempotensi.
   - **Kasus Duplicate Credit** (`sub_order_id` muncul > 1 kali di `wallet_transactions`): Verifikasi apakah terjadi double-trigger `POST /orders/suborder/:id/complete` secara paralel; bekukan penarikan dana sementara pada toko terkait dan buat jurnal pembalik (*debit adjustment*) sesuai prosedur Treasury.
   - **Kasus Beda Nominal**: Periksa apakah terjadi pembulatan *floating point* di pihak konsumen atau perubahan tarif `commissionRate`; gunakan nilai snapshot `sub_orders.adminFeeAmount` (`Decimal(12,2)`) sebagai satu-satunya angka otoritatif.

## Referensi Terkait

- [10-data-model/erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md) — Skema relasional lengkap 12 tabel dan tipe `Decimal(12,2)`.
- [10-data-model/redis-keys.md](../10-data-model/redis-keys.md) — Spesifikasi `platform:settings:global` dan kunci rate limit.
- [20-business-flows/financial-reporting-and-waterfall.md](../20-business-flows/financial-reporting-and-waterfall.md) — Penjelasan rinci 5-Step Financial Waterfall & GMV SSOT.
