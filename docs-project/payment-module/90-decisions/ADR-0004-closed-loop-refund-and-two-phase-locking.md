---
title: "ADR-0004: Mesin Closed-Loop Refund 2-Fase dengan PostgreSQL FOR UPDATE Row Locking & Matriks Alokasi Biaya"
module: payment-module
doc_type: adr
status: accepted
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/prisma/payment/schema.prisma
  - src/modules/notification/service/notification.listener.ts
---

# ADR-0004: Mesin *Closed-Loop Refund* 2-Fase dengan PostgreSQL `FOR UPDATE` Row Locking & Matriks Alokasi Biaya

## Context and Problem Statement

Proses pengembalian dana (*refund*) e-commerce dapat dipicu secara bersamaan dari beberapa sumber: admin finance melalui `RefundDrawer` (`POST /api/v1/admin/payments/refunds`), endpoint RBAC standar (`POST /api/v1/payments/refunds`), serta pembatalan sub-order otomatis (`@OnEvent('suborder.cancelled_refund_required')`) pada pesanan multi-toko.

Tanpa mekanisme konkurensi dan pembatasan jalur dana yang tepat, sistem menghadapi tiga risiko kritis:

1. **Race Condition Over-Refund / Double-Refund**: Dua permintaan refund paralel atas `paymentId` yang sama dapat sama-sama membaca sisa kuota yang belum terpotong dan mengeluarkan dana melebihi `Payment.amount`.
2. **Database Connection Pool Starvation**: Pool koneksi PostgreSQL modul pembayaran dibatasi ketat (`DB_POOL_MAX_PAYMENT=3` pada `.env.example`). Jika pemanggilan HTTP eksternal ke Midtrans Core API (`POST /v2/:transactionId/refund`, latensi 1–5 detik) dieksekusi *di dalam* transaksi database `FOR UPDATE`, 3 permintaan refund bersamaan akan langsung melumpuhkan seluruh transaksi pembayaran di modul ini.
3. **Pengalihan Dana (*Internal Fraud*) & Ambiguitas Beban Biaya**: Mengizinkan admin mengetik nomor rekening tujuan secara bebas membuka celah penggelapan kas, sementara ketidakjelasan penanggung biaya MDR/transfer memicu sengketa antara pembeli, penjual, dan platform.

---

## Decision Drivers

- **Zero Over-Refund Invariant**: Total seluruh refund aktif (`PENDING`, `APPROVED`, `PROCESSED`) untuk satu `paymentId` tidak boleh melebihi `Payment.amount` (dihitung dengan `Decimal`).
- **Perlindungan Pool Koneksi DB**: Panggilan jaringan ke Midtrans **WAJIB** berlangsung di luar transaksi/lock PostgreSQL.
- **Closed-Loop Reversal**: Dana hanya kembali ke instrumen asal (atau saldo akun untuk kanal satu arah VA) tanpa kolom input nomor rekening bebas.
- **Kepatuhan Matriks Alokasi Biaya Konsumen**: Pembeli menerima 100% dana utuh apabila pembatalan bukan kesalahannya.

---

## Considered Options

- **Opsi 1 — Single Long DB Transaction (`FOR UPDATE` Membungkus Panggilan HTTP Midtrans)**: Memegang lock baris `Payment` hingga HTTP Midtrans selesai.
- **Opsi 2 — Optimistic Check Tanpa Row Lock**: Membaca total refund lalu memanggil Midtrans dan menyisipkan baris `Refund`.
- **Opsi 3 — 2-Phase Row-Locked Closed-Loop Refund Engine**: Fase 1 mengunci baris `Payment` secara singkat (`SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE`) untuk memverifikasi kuota, mengecek idempotensi, dan menyisipkan baris `Refund` berstatus `PENDING` sebagai reservasi kuota; Fase 2 memanggil Midtrans Direct Refund *di luar* transaksi DB (khusus kanal yang mendukung); Fase 3 memfinalisasi `Refund -> PROCESSED`, menulis `PaymentLog`, dan memperbarui `Payment -> REFUNDED` jika lunas penuh; Fase 4 memancarkan event pasca-commit.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — 2-Phase Row-Locked Closed-Loop Refund Engine** (`PaymentRefundService.executeClosedLoopRefund`).

### Alur 4 Fase Aktual di `PaymentRefundService`

```mermaid
sequenceDiagram
    autonumber
    participant Caller as "Admin / Auto-Refund Event"
    participant Svc as "PaymentRefundService"
    participant DB as "PostgreSQL (larisin_payments)"
    participant Midtrans as "Midtrans Core API"
    participant Bus as "EventEmitter2"

    Caller->>Svc: executeClosedLoopRefund(input)
    rect rgb(235, 245, 255)
        Note over Svc,DB: Fase 1 — Short Row Lock (Reservasi Kuota)
        Svc->>DB: BEGIN + SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE
        Svc->>DB: Cek idempotencyKey & SUM(Refund PENDING/APPROVED/PROCESSED)
        Svc->>DB: INSERT Refund (status = PENDING) + COMMIT
    end
    Note over Svc,Midtrans: Fase 2 — External Network I/O (Di Luar DB Lock)
    opt paymentMethod in [credit_card, gopay, qris, shopeepay]
        Svc->>Midtrans: POST /v2/:transactionId/refund (amount, refund_key)
        Midtrans-->>Svc: Response / Error
    end
    rect rgb(235, 255, 240)
        Note over Svc,DB: Fase 3 — Finalisasi & Audit Trail
        Svc->>DB: BEGIN + UPDATE Refund -> PROCESSED + INSERT PaymentLog
        Svc->>DB: If fully refunded -> UPDATE Payment -> REFUNDED + COMMIT
    end
    Note over Svc,Bus: Fase 4 — Post-Commit Domain Event
    Svc->>Bus: Emit payment.refund_processed
```

### Matriks Alokasi Biaya (Cost Allocation Matrix)

| Skenario Pembatalan / Refund | Penanggung Biaya MDR & Fee Transfer | Keterangan Operasional |
|---|:---:|---|
| Pembatalan oleh Penjual (Stok Habis / SLA Terlewat) | **Penjual (Vendor)** | Pembeli menerima 100% pengembalian utuh; biaya dibebankan ke dompet vendor. |
| Sengketa Barang Cacat / Salah Kirim | **Penjual (Vendor)** | Pembeli menerima 100% pengembalian utuh; biaya retur/MDR dibebankan ke vendor. |
| Pembeli Membatalkan Sebelum Diproses Toko | **Platform** | Pengembalian bebas biaya potongan (Rp 0) untuk menjaga retensi pembeli. |
| Pencairan Khusus ke Bank Luar via Midtrans IRIS | **Penerima Pencairan** | Biaya kliring flat Rp 5.000 (`Net = Gross - Rp 5.000`). |

### Positive Consequences

- Menjamin sterilisasi *over-refund* dan *double auto-refund* (via `idempotencyKey = ref-auto-{payment.id}-{subOrderId}`) meski permintaan datang serentak.
- Menjaga durasi kunci PostgreSQL tetap di kisaran beberapa milidetik sehingga pool kecil (`DB_POOL_MAX_PAYMENT=3`) tidak habis saat Midtrans melambat.
- Mendukung *partial refund* multi-toko dengan opsi `clampToRemaining: true` untuk pembatalan sub-order otomatis.
- Menutup celah pengalihan dana internal karena tidak menerima input nomor rekening bebas.

### Negative Consequences

> [!WARNING] Implementation Note
> Kode berjalan saat ini memiliki **lima keterbatasan teknis (*technical debt*)** yang wajib dicatat secara transparan dan dijadwalkan untuk remediasi:
>
> 1. **Silent Fallback ke `PROCESSED` Saat Direct Refund Midtrans Gagal**: Pada Fase 2 (`payment-refund.service.ts` baris 207–222), apabila `midtransService.refundTransaction(...)` melempar error, pengecualian hanya di-log sebagai `warn` dan Fase 3 **tetap mengubah `Refund.status` menjadi `PROCESSED`**. Satu-satunya penanda kegagalan gateway adalah flag `directRefundSucceeded: false` di dalam `PaymentLog.rawData`. Idealnya status harus menjadi `FAILED` atau `PENDING_MANUAL_REVIEW` agar tidak menipu admin/pembeli.
> 2. **Belum Ada Tabel & Ledger Buyer Refund Wallet**: Pembayaran Virtual Account tidak didukung direct refund oleh Midtrans, dan label UI menyebut `"Saldo Akun Larisin"`, namun **belum ada tabel dompet pembeli (`BuyerWallet`)** di skema Prisma mana pun. Pencairan refund VA ke pembeli saat ini belum dikreditkan otomatis ke saldo terkelola.
> 3. **Tipe Kolom `Float` & Tanpa Foreign Key Database pada `Refund`**: Di `src/prisma/payment/schema.prisma`, `Payment.amount` dan `Refund.amount` bertipe `Float` (double precision PostgreSQL, bukan `Decimal(15,2)`) dan `Refund.paymentId` tidak memiliki relasi `@relation` / foreign key tingkat DB (hanya indeks).
> 4. **Webhook Midtrans `refund` / `partial_refund` Terblokir di Rekonsiliasi**: Pada `PaymentReconciliationService.reconcilePaymentStatus`, guard `if ((payment.status === 'PAID' || payment.status === 'REFUNDED') && status !== payment.status) return payment;` dan klausa `status: { notIn: ['PAID', 'REFUNDED', status] }` membuat webhook `refund` / `partial_refund` yang datang dari Midtrans Dashboard untuk transaksi `PAID` diabaikan diam-diam.
> 5. **Notifikasi Pembeli Terlewat**: Event `payment.refund_processed` yang dipancarkan Fase 4 tidak menyertakan `userId` maupun `customerEmail` yang diharapkan oleh `NotificationListener.handlePaymentRefundProcessed`.

---

## Pros and Cons of the Options

### Opsi 1: Single Long DB Transaction (`FOR UPDATE` Membungkus Panggilan HTTP Midtrans)

- **Good**, karena implementasinya lebih ringkas (hanya satu blok `$transaction`) dan langsung rollback jika Midtrans gagal.
- **Bad**, karena menahan koneksi pool PostgreSQL selama latensi HTTP eksternal (1–5 detik), sangat rentan memicu *connection timeout* massal pada pool `DB_POOL_MAX_PAYMENT=3` serta *partial commit* bila Midtrans sukses tetapi koneksi DB terputus.

### Opsi 2: Optimistic Check Tanpa Row Lock

- **Good**, karena tanpa contention lock database.
- **Bad**, karena rentan *TOCTOU race condition* di mana dua permintaan paralel meloloskan total refund melebihi nominal transaksi asli.

### Opsi 3: 2-Phase Row-Locked Closed-Loop Refund Engine

- **Good**, karena mencegah *over-refund* secara deterministik sambil menjaga durasi lock database tetap milidetik dan memisahkan kegagalan jaringan eksternal dari kesehatan pool database.
- **Bad**, karena membutuhkan penanganan state *in-flight* (`PENDING` → `PROCESSED`/`FAILED`) secara cermat pada Fase 2–3 agar kegagalan gateway tidak berakhir menjadi `PROCESSED` palsu.
