---
title: Integrasi Frontend B2C — Halaman Promo, Dompet Voucher & Conversion UX 2026
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/voucher.service.ts
  - src/modules/order/dto/voucher.dto.ts
---

# Integrasi Frontend B2C — Halaman Promo, Dompet Voucher & Conversion UX 2026

Panduan ini mendokumentasikan arsitektur integrasi voucher pada B2C Storefront (`microfrontend-gadgeton/b2c-workspace/apps/storefront`): mulai dari pemisahan SSOT kalkulasi di `voucherCalculator.ts`, hidrasi `CartItem.categoryId`, klaim kode publik & rahasia (`claim-by-code`), **Auto-Best `★ Paling Hemat`**, **1-Click Claim & Pakai**, **Upsell AOV Progress Bar**, **Scarcity Bar**, hingga validasi *Zero-Trust* ber-debounce di `/checkout`.

---

## 1. Sumber Data & Pemisahan Katalog Publik vs Dompet Pribadi (Anti-IDOR)

| Kebutuhan UI | Endpoint Backend (via Next.js rewrite `/api/*` → `/api/v1/*`) | Keterangan |
|---|---|---|
| Katalog voucher publik aktif (`/promo`, `PromoCards`, modal 1-click claim) | `GET /api/vouchers?limit=50` | Hanya mengembalikan voucher `PUBLIC` dengan `resolvedCategoryIds` & `targetCategories`. |
| Dompet voucher pribadi (`/promo`, `/cart`, `/checkout`) | `GET /api/vouchers/my` (`?includeUsed=true`) | **Anti-IDOR**: wajib sesi JWT; frontend **tidak mengirim** `userId` di query string dan **tidak menggunakan** fallback `localStorage` kadaluarsa. |
| Klaim voucher publik per kartu | `POST /api/vouchers/:id/claim` | Transaksi atomik `SELECT ... FOR UPDATE`; memperbarui TanStack Query cache & `BroadcastChannel('larisin-vouchers')` dalam 0ms. |
| Klaim kode manual (`PUBLIC` maupun `PRIVATE`) | `POST /api/vouchers/claim-by-code` | Idempoten (`alreadyClaimed: true` jika belum dipakai), bekerja untuk kode VIP/rahasia (cth: `VIPEXTRA50K`) dan katalog > 20 voucher. |
| Validasi otoritatif keranjang (`/checkout`) | `POST /api/vouchers/validate` | Debounced 300ms di `/checkout`; server menimpa harga & `categoryId` dari Product Catalog DB (*Zero-Trust*). |

---

## 2. Pure Domain SSOT (`voucherCalculator.ts`) & Hidrasi `CartItem.categoryId`

- **Hidrasi `CartItem.categoryId`**: `cartStore.ts` menyimpan `categoryId` & `categoryName` dari respons `CartService.getCartByUserId()` serta dari seluruh jalur penambahan ke keranjang (`ProductDetailClient.tsx`, `ProductCard.tsx`, `account/wishlist/page.tsx`).
- **Pure Calculator (`src/utils/voucherCalculator.ts`)**:
  - Menghapus total 150 baris *keyword heuristic* (`gadget`, `msi`, `asus`, `lumina`).
  - `evaluateVoucherEligibility()` memakai $O(1)$ `Set` lookup terhadap `voucher.resolvedCategoryIds` (hasil ekspansi 3 tingkat dari backend) untuk menghitung `qualifyingSubtotal`, `estimatedDiscount`, `shortageAmount`, dan `progressPercent`.
  - Mendukung penuh `FIXED_AMOUNT` & `PERCENTAGE` + plafon `maxDiscountAmount`.
  - `findBestEligibleVoucher()` memilih voucher dengan penghematan IDR terbesar (tie-breaker: `expiresAt` terdekat).
  - `selectFeaturedPromoVoucher()` memilih voucher unggulan beranda secara dinamis tanpa *hardcode* kode `GADGETON50K`.

---

## 3. Matriks 5 Status Kartu Promo (`/promo`) & Klaim Kode Rahasia

Halaman `/promo` menyediakan:
1. **Bar Klaim Kode Promo** di header Voucher Hub (`useClaimVoucherByCode`) + dukungan `?claimCode=<KODE>` untuk *post-login auto-claim*.
2. **Scarcity Progress Bar** per kartu (`computeQuotaUrgency`): menampilkan persentase klaim, animasi urgensi amber-merah saat klaim ≥ 80% (`Hampir habis! Sisa X kupon`), dan chip kategori klik-langsung ke `/shop?category={slug}`.
3. **5 Status Deterministik**:

| Prioritas | Kondisi Evaluasi | Badge Status | Tombol Aksi |
|---|---|---|---|
| **1** | `claimed?.isUsed === true` | `Sudah Digunakan` (`slate`) | Disabled (`Sudah Digunakan`) |
| **2** | `claimed && !claimed.isUsed` | `Tersimpan di Akun` (`emerald`) | Link **`Gunakan →`** (`/checkout?voucher={id}`) |
| **3** | `lifecycleStatus === 'UPCOMING'` | `Segera Hadir` (`amber`) | Disabled (`Mulai DD MMM HH:mm WIB`) |
| **4** | `urgency.isExhausted === true` | `Kuota Habis` (`slate`) | Disabled (`Kuota Habis`) |
| **5** | Default (aktif, tersedia) | `100% Subsidi · Nx Pakai` | Tombol **`Klaim Kupon`** |

---

## 4. Conversion UX di `/cart`, `/checkout`, dan `VoucherSelectorModal`

- **Auto-Best `★ Paling Hemat`**:
  - Di `VoucherSelectorModal`, daftar dompet diurutkan otomatis dengan pemenang penghematan terbesar di posisi teratas berlabel `★ Paling Hemat`.
  - Di `/cart`, jika belum ada voucher terpasang tetapi ada voucher eligible di dompet, tampil banner 1-klik *"Hemat Rp X dengan KODE — Pakai"*.
- **1-Click Claim & Pakai**: Di bagian bawah `VoucherSelectorModal`, voucher publik aktif yang belum diklaim langsung bisa diklaim dan dipilih dalam 1 klik tanpa meninggalkan checkout.
- **Upsell AOV Progress Bar**: Voucher yang belum memenuhi `minPurchase` atau kategori menampilkan progress bar + tombol deep-link *"Tambah Produk →"* menuju `/shop?category={slug}` (atau `/shop`).
- **Debounced Zero-Trust Validation di `/checkout`**: Setiap perubahan voucher atau item memicu `POST /api/vouchers/validate` (debounce 300ms) sehingga nominal diskon yang tampil di ringkasan tagihan selalu sinkron 100% dengan perhitungan server sebelum klik *"Bayar Sekarang"*.

---

## 5. Referensi Terkait

- [API Vouchers & Promos](../30-api-reference/vouchers-and-promos.md)
- [Siklus Hidup Voucher & Keamanan Promo](../20-business-flows/vouchers-and-promo-security.md)
- [Integrasi Frontend B2B Admin & Vendor](./b2b-admin-voucher-management-ui.md)
