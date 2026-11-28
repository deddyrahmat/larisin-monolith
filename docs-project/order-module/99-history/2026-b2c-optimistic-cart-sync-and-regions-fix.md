---
title: "Record Histori: Perbaikan Optimistic Cart Sync Pasca-Login & Kegagalan SSL /api/v1/regions/provinces"
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
incident_date: 2026-10-15
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/cart.controller.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/regions/regions.service.ts
supersedes:
  - docs/fix-plans/fixing-auth/05-b2c-optimistic-auth-and-cart-sync.md
  - docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md
---

# Record Histori: Perbaikan Optimistic Cart Sync Pasca-Login & Kegagalan SSL `/api/v1/regions/provinces`

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Kejadian / Audit**: Oktober 2026
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Dua insiden kritis mengganggu corong konversi belanja B2C (*cart-to-checkout funnel*): (1) setelah login, tombol **"+ Keranjang"** sering gagal atau mengalami rollback karena *race condition* hidrasi `authStore` dan pemanggilan `await fetchCart()` yang memblokir navigasi; (2) pada uji beban Autocannon (20 koneksi konkuren, 10 detik), endpoint `/api/v1/regions/provinces` yang dipakai formulir alamat checkout mengalami **4,6% error rate (48 request gagal)** akibat penolakan SSL dari proxy pihak ketiga `wilayah.id`.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

### 2.1 Post-Login Cart Sync & Add-to-Cart Race Condition

1. **Partialize `authStore` Cacat**: Konfigurasi persist Zustand hanya menyimpan `user` (`partialize: (state) => ({ user: state.user })`), sehingga saat *rehydration* nilai `status` kembali ke `'unknown'` dan `isAuthenticated` menjadi `false`. Akibatnya, *Navbar* berkedip menampilkan tombol *"Masuk"* (*Flash of Unauthenticated UI*) dan `ProductDetailClient` menolak klik **"+ Keranjang"**.
2. **Blocking Network Waterfall di Halaman Login**: Formulir `/login` dan `/verify-otp` sebelumnya memanggil `await authService.getMe()` (padahal `POST /api/v1/auth/login` sudah mengembalikan objek `user`) lalu memblokir transisi halaman dengan `await useCartStore.getState().fetchCart()`, menambah jeda 400–1.000 ms.

### 2.2 Kegagalan SSL Proxy `/api/v1/regions/provinces`

- `RegionsService` sebelumnya disetel ke mode default `'PROXY'` yang meneruskan permintaan langsung ke `https://wilayah.id/api/provinces.json`.
- Di bawah beban 20 koneksi konkuren, server pihak ketiga menolak handshake SSL (*SSL alert number 80*), mengakibatkan throughput mentok di **107 req/s**, latensi maksimum **1.327 ms**, dan **4,6% kegagalan** yang langsung memblokir pengisian alamat pengiriman saat checkout.

---

## 3. Solusi yang Diterapkan

### 3.1 Optimistic Auth & Non-Blocking Cart Synchronization

1. **Full Auth Persistence + `onRehydrateStorage`**: Memperluas `partialize` di `authStore.ts` untuk mencakup `user`, `status`, dan `isAuthenticated`, disertai hook `onRehydrateStorage` yang langsung menyetel sesi optimis apabila `state.user` tersedia.
2. **Helper Terpusat `cartStore.isUserAuthenticated()`**: Mengevaluasi `status === 'authenticated' || isAuthenticated || Boolean(user?.id)` sehingga klik **"+ Keranjang"** setelah login tidak pernah gagal palsu.
3. **Fire-and-Forget `fetchCart()`**: Menghapus panggilan redundan `authService.getMe()` serta mengubah `fetchCart()` di `/login` dan `/verify-otp` menjadi panggilan latar belakang non-blocking + `router.replace(redirectUrl)`.

### 3.2 Migrasi `/api/v1/regions/provinces` ke Database Lokal + In-Memory RAM Cache

1. Mengubah mode default `dataSource` di `src/modules/regions/regions.service.ts` menjadi **`'DATABASE'`**, memanfaatkan data master PostgreSQL lokal (`regions_provinces`: 38 baris, `regions_regencies`: 514 baris, `regions_districts`: 7.285 baris).
2. Menambahkan **In-Memory Master Cache** di RAM untuk daftar provinsi sehingga pembacaan berulang dilayani dalam ~1 ms tanpa menyentuh jaringan eksternal maupun database.

### 3.3 Hasil Benchmark Verifikasi (Before vs After)

| Metrik (`/api/v1/regions/provinces`) | Sebelum (Mode `PROXY`) | Sesudah (Mode `DATABASE` + RAM Cache) | Peningkatan |
|---|---:|---:|---|
| Throughput (RPS) | 107 req/s | **1.337 req/s** | 12,5× lebih tinggi |
| Rata-Rata Latensi | 95,5 ms | **14,4 ms** | Turun 85% |
| Latensi Maksimum | 1.327 ms | **67 ms** | Turun 95% |
| Error Rate | **4,6% (48 gagal)** | **0% (15.000 sukses)** | 100% mandiri & stabil |

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Integrasi B2C Cart & Multi-Store Checkout: [60-frontend-integration/b2c-cart-and-multi-store-checkout.md](../60-frontend-integration/b2c-cart-and-multi-store-checkout.md)
- Alur Sesi Keranjang: [20-business-flows/cart-and-session-lifecycle.md](../20-business-flows/cart-and-session-lifecycle.md)
- Keputusan Arsitektur: [ADR-0004: Force-Login Cart & Zero-Pollution Seeding](../90-decisions/ADR-0004-force-login-cart-and-zero-pollution-seeding.md)
