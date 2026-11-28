---
title: Kamus Redis Keys & Idempotency Cache Payment Module
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Kamus Redis Keys & Idempotency Cache Payment Module

Dokumen ini memetakan seluruh key Redis yang benar-benar dibaca dan ditulis oleh `PaymentModule` serta middleware rate-limiter yang melindunginya. Seluruh nilai TTL dan format key di bawah ini telah diverifikasi langsung terhadap `src/modules/payment/service/payment.service.ts`.

> [!IMPORTANT]
> **Klarifikasi Penting tentang Redis Pub/Sub**:
> Dokumentasi lama mengklaim bahwa `PaymentGateway` berlangganan saluran Redis Pub/Sub `payment_updates`. Pada arsitektur **Larisin Monolith** saat ini, saluran Redis Pub/Sub tersebut **sudah dihapus sepenuhnya**. Seluruh broadcast pembaruan status pembayaran dan pesanan ke WebSocket berjalan 100% in-process melalui **`EventEmitter2`** (lihat [ADR-0006](../90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)).

---

## 1. Inventaris Key Redis Aktif (Code-Verified)

| Key Pattern | Pemilik | Tipe | TTL Aktual | Tujuan & Perilaku |
|---|---|---|---|---|
| `idemp:payment:res:{userId\|anon}:{orderId}:{cleanKey}` | `PaymentService` | `String` (JSON) | **300 detik** (`5 menit`) | Menyimpan hasil respons `createPayment()` yang telah sukses agar permintaan ulang `POST /api/v1/payments/charge` dengan `Idempotency-Key` sama langsung mengembalikan payload identik tanpa memanggil Midtrans lagi. |
| `idemp:payment:lock:{userId\|anon}:{orderId}:{cleanKey}` | `PaymentService` | `String` (`"1"`) | **15 detik** | Distributed mutex (`SET key 1 EX 15 NX`) untuk mencegah dua replika server memproses permintaan charge identik pada milidetik yang sama. Dihapus di blok `finally` oleh pemegang kunci. |
| `ratelimit:api:{tier}:{identity}` | `ApiRateLimitGuard` (Shared) | Counter / Window | **60 detik** | Membatasi laju permintaan API global: tier `transactional_write` (**30 req/menit**) untuk `POST /payments` & `POST /payments/charge`, serta `public_read` (**240 req/menit**) untuk endpoint baca. **Dikecualikan** (`@SkipRateLimit()`) pada 4 endpoint webhook. |

---

## 2. Mekanisme 3-Lapis Deduplikasi `POST /api/v1/payments/charge`

Saat frontend memanggil `POST /api/v1/payments/charge` dengan header `Idempotency-Key` (atau `x-idempotency-key`), `PaymentService.createPaymentWithIdempotency()` menjalankan urutan perlindungan berikut:

```mermaid
flowchart TD
    REQ["POST /api/v1/payments/charge<br/>Header: Idempotency-Key"] --> CHECK_KEY{"Apakah cleanKey<br/>tersedia?"}
    CHECK_KEY -->|"Tidak"| DIRECT["Langsung createPayment(dto)<br/>(mengandalkan DB PENDING re-entry)"]
    CHECK_KEY -->|"Ya"| INFLIGHT{"Ada di inFlightCharges<br/>Map in-process?"}
    INFLIGHT -->|"Ya"| SHARE["Return Promise yang sama<br/>(Coalescing)"]
    INFLIGHT -->|"Tidak"| CACHE{"GET idemp:payment:res:*<br/>di Redis?"}
    CACHE -->|"Hit"| RETURN_CACHE["Return JSON cached response"]
    CACHE -->|"Miss / Redis down"| LOCK["SET idemp:payment:lock:* 1 EX 15 NX"]
    LOCK -->|"OK (Lock acquired)"| EXEC["Eksekusi createPayment(dto)"]
    LOCK -->|"Gagal (Contention)"| WAIT["Sleep 350 ms → Cek ulang cache"]
    WAIT -->|"Hit"| RETURN_CACHE
    WAIT -->|"Tetap Miss"| EXEC
    EXEC --> SAVE["SETEX idemp:payment:res:* 300 JSON<br/>DEL idemp:payment:lock:* (finally)"]
```

### Detail Konstruksi Key di Kode (`payment.service.ts`)

```typescript
const IDEMPOTENCY_RESULT_TTL_SEC = 300;
const IDEMPOTENCY_LOCK_TTL_SEC = 15;

const scopeKey = `${dto.userId || 'anon'}:${dto.orderId}:${cleanKey}`;
const cacheKey = `idemp:payment:res:${scopeKey}`;
const lockKey = `idemp:payment:lock:${scopeKey}`;
```

- **Isolasi Scope Per Pengguna & Pesanan**: Karena `scopeKey` menyertakan `userId` dan `orderId`, pengguna lain tidak dapat menebak atau mencuri hasil cache meskipun mereka menggunakan `Idempotency-Key` yang kebetulan sama.
- **Graceful Degradation saat Redis Tidak Tersedia**: `RedisService` di-inject dengan dekorator `@Optional()`. Jika Redis mati atau `client.status !== 'ready'`, `getRedisClientSafe()` mengembalikan `null` dan sistem secara otomatis turun ke fallback `inFlightCharges` Map (in-process) ditambah cek re-entry database (`existing?.status === 'PENDING' && existing.expiresAt > now()`).

> [!WARNING] Implementation Note
> **Celah Race Condition saat Lock Contention (Multi-Replika)**:
> Pada `payment.service.ts` baris 248–255, jika permintaan kedua gagal mendapatkan `lockKey` (`acquiredLock === false`), sistem hanya menunggu **`350 ms`** lalu memeriksa `cacheKey` satu kali. Apabila panggilan ke Midtrans Snap oleh permintaan pertama memakan waktu > 350 ms (hal yang lumrah untuk panggilan HTTP eksternal 500–1500 ms), permintaan kedua akan **tetap lanjut mengeksekusi `createPayment(dto)` secara paralel**. Pada instance tunggal, risiko ini diredam oleh `inFlightCharges` Map, tetapi pada deployment multi-replika di masa depan, mekanisme ini disarankan ditingkatkan menjadi polling dengan backoff atau mengembalikan HTTP `409 Conflict` (*request in progress*).

---

## 3. Kebijakan Memori, Eviction & Operasional `redis-cli`

- **Database Redis**: Menggunakan **Redis DB 0** bersama modul monolith lainnya.
- **Kebijakan Eviction yang Disarankan**: `allkeys-lru` atau `volatile-ttl` aman untuk key `idemp:payment:*` karena seluruh key bersifat sementara (15 detik dan 300 detik) dan kebenaran final tetap berada di PostgreSQL `larisin_payments`.
- **Dampak Eviction Dini**: Jika `idemp:payment:res:*` terhapus sebelum 300 detik, permintaan ulang masih diamankan oleh pengecekan baris `Payment` berstatus `PENDING` di database (`createPayment()` langsung mengembalikan `snapToken` lama tanpa membuat transaksi Midtrans baru).

### Perintah Diagnostik `redis-cli` (Jangan Gunakan `KEYS *` di Production)

```bash
# 1. Memindai seluruh key idempotency charge yang aktif secara aman (non-blocking)
redis-cli --scan --pattern "idemp:payment:*"

# 2. Memeriksa sisa TTL dan isi cache untuk order tertentu
redis-cli TTL "idemp:payment:res:<userId>:<orderId>:<idempotencyKey>"
redis-cli GET "idemp:payment:res:<userId>:<orderId>:<idempotencyKey>"

# 3. Memeriksa apakah lock masih tertahan akibat crash proses sebelumnya
redis-cli TTL "idemp:payment:lock:<userId>:<orderId>:<idempotencyKey>"

# 4. Menghapus manual cache idempotency jika diperlukan saat troubleshooting darurat
redis-cli DEL "idemp:payment:res:<userId>:<orderId>:<idempotencyKey>"
```
