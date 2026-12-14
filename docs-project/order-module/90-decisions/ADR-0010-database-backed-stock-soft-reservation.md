---
title: "ADR-0010: Database-Backed Stock Soft-Reservation Ledger & Adaptive Expiry"
module: order-module
doc_type: adr
status: accepted
date: 2026-12-14
owner: "@team-order"
---

# ADR-0010: Database-Backed Stock Soft-Reservation Ledger & Adaptive Expiry

## Konteks

Proposal awal menyarankan *"Redis lock 15 menit"* pada `OrderService.createOrderFromCart()`. Audit kode menunjukkan:
1. Jalur produksi aktif adalah `ParentOrderService.createParentOrder()` (`POST /orders/parent`).
2. Mutex Redis per produk memblokir 99 pembeli lain saat 1 pembeli checkout 1 unit.
3. Redis-only TTL counter bersifat volatil, keyspace notification bersifat *at-most-once*, dan memecah *Single Source of Truth* terhadap katalog PostgreSQL (`larisin_products`).
4. `SubOrderItem` / `OrderItem` belum menyimpan `variantId` & `variantName`, dan `OrderModule` belum memiliki `@Cron` sweeper untuk membersihkan *abandoned checkout*.

## Keputusan

1. **PostgreSQL (`larisin_products`) sebagai Single Owner Inventori & Reservasi:**
   - Menambahkan kolom `reservedStock Int @default(0)` pada `Product` & `ProductVariant` dengan invarian `physicalStock = stock + reservedStock` (`stock` tetap *available-to-sell*) dan SQL `CHECK (stock >= 0 AND "reservedStock" >= 0)`.
   - Menambahkan tabel ledger idempoten `StockReservation` (`orderId @unique`) dan `StockReservationItem` (`subOrderId`, `variantId`, `releasedQty`).
2. **2-Phase Adaptive Hold:**
   - Hold awal **15 menit** (`ORDER_RESERVATION_TTL_MINUTES=15`) saat order dibuat (`PENDING / UNPAID`).
   - Saat `/payments/charge` membuat transaksi Midtrans Snap, `ParentOrder.paymentExpiresAt` dan `StockReservation.expiresAt` diperpanjang otomatis sesuai `Payment.expiresAt` (15 menit untuk metode instan seperti QRIS/E-Wallet/Card, 1440 menit untuk Virtual Account).
3. **Redis di Peran Fast-Path Guard:**
   - `CheckoutIdempotencyService` (`Idempotency-Key` 24 jam + in-flight mutex 30 detik + payload fingerprint check).
   - Distributed Cron Lock pada `OrderReservationSweeperScheduler` (`@Cron(EVERY_MINUTE)`).
4. **Anti-Hoarding & Late-Payment Safety Net:**
   - Batas `ORDER_MAX_ACTIVE_UNPAID_PER_USER=3` pesanan `PENDING/UNPAID` aktif per user.
   - `markParentOrderAsPaid()` memakai `FOR UPDATE`: jika webhook `settlement` tiba setelah order `CANCELLED/EXPIRED`, sistem mencoba `tryReReserveAndConfirmOrder()`, dan bila stok habis memicu `order.late_payment_refund_required` untuk *closed-loop auto-refund*.

## Konsekuensi

- **Positif:** Zero overselling, zero variant stock leak, 100% tahan restart Redis, dan seller melihat transparansi `stock` vs `reservedStock`.
- **Negatif / Trade-off:** Membutuhkan migrasi aditif pada `larisin_products` & `larisin_orders` serta sinkronisasi `variantId` di B2C Storefront.
