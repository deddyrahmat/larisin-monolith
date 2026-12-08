---
title: Integrasi Frontend B2C — Halaman Promo, Dompet Voucher & Conversion UX 2026
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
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
  - `evaluateVoucherEligibility()` memakai $O(1)$ `Set` lookup terhadap `voucher.resolvedCategoryIds` (hasil ekspansi 3 tingkat dari backend), mendeteksi **`EXHAUSTED`** (`usedCount >= quota` — *First-Pay First-Served*), serta mendukung `minPurchaseBasis` (`ELIGIBLE_ITEMS` vs `CART_TOTAL` dengan diskon selalu di-cap ke `qualifyingSubtotal`).
  - Mendukung penuh `FIXED_AMOUNT` & `PERCENTAGE` + plafon `maxDiscountAmount`.
  - `formatVoucherTermsSummary()` & `computeQuotaUrgency()` menerapkan **Smart Urgency Threshold (Opsi A)** berbasis kuota pakai (`usedCount / quota`): menyembunyikan progress bar bila pemakaian `< 70%` dan sisa `> 5` (tidak pernah menampilkan `0%`), menampilkan bar urgensi saat `≥ 70%` atau sisa `≤ 5`, dan menandai `Kuota Habis` di `100%`.
  - `findBestEligibleVoucher()` memilih voucher dengan penghematan IDR terbesar (tie-breaker: `expiresAt` terdekat) sambil mengabaikan voucher `EXHAUSTED`.
  - `selectFeaturedPromoVoucher()` memilih voucher unggulan beranda secara dinamis tanpa *hardcode* kode `GADGETON50K`.

---

## 3. Komponen Reusable `BuyerVoucherCard` & Matriks Status (`/promo`)

Halaman `/promo` kini me-render seluruh kartu melalui komponen reusable kanonik **`src/components/voucher/BuyerVoucherCard.tsx`** (yang memiliki mirror visual 1:1 pada `BuyerVoucherCardPreview.tsx` di B2B Admin) dengan jaminan:
1. **Zero Data-vs-Copy Drift**: Baris utama selalu memakai `termsSummary` (auto-generated dari skema diskon & min. belanja); `description` hanya tampil bila ada catatan tambahan opsional.
2. **Bebas Jargon Akuntansi Internal**: Teks internal `100% Subsidi` telah dihapus dari tampilan pembeli dan diganti dengan informasi keputusan beli **`Berlaku 1x · Tidak dapat digabung`**.
3. **Bar Klaim Kode Promo** di header Voucher Hub (`useClaimVoucherByCode`) + dukungan `?claimCode=<KODE>` untuk *post-login auto-claim*.
4. **Smart Urgency Bar (`computeQuotaUrgency`)**: Tidak lagi menampilkan progress bar `0%` yang merusak kepercayaan; bar urgensi hanya muncul ketika kuota pakai `≥ 70%` atau tersisa `≤ 5` kupon.
5. **Copywriting Jujur**: Seluruh klaim *"Gratis Ongkir"* dan *"gabungkan voucher + gratis ongkir"* telah dibersihkan dari `/promo`, beranda, `/shop`, `/help`, `/login`, `/register`, dan `/blog`.
6. **Prioritas Status Deterministik** *(perhatikan: `Kuota Habis` menimpa status `Tersimpan di Akun` pada model First-Pay First-Served)*:

| Prioritas | Kondisi Evaluasi | Badge / Footer | Tombol Aksi |
|---|---|---|---|
| **1** | `claimed?.isUsed === true` | `Sudah Digunakan` (`slate`) | Disabled (`Sudah Digunakan`) |
| **2** | `urgency.isExhausted === true` (`usedCount >= quota`) | `Kuota Habis` (`slate`) | Disabled (`Kuota Habis`) |
| **3** | `claimed && !claimed.isUsed` | `Tersimpan di Akun` (`emerald`) | Link **`Gunakan →`** (`/checkout?voucher={id}`) |
| **4** | `lifecycleStatus === 'UPCOMING'` | `Segera Hadir` (`amber`) | Disabled (`Mulai DD MMM HH:mm WIB`) |
| **5** | `voucher.isClaimFull === true` (batas klaim opsional penuh) | `Klaim Penuh` (`slate`) | Disabled (`Klaim Penuh`) |
| **6** | Default (aktif, tersedia) | `Berlaku 1x · Tidak dapat digabung` | Tombol **`Klaim Kupon`** |

---

## 4. Conversion UX di `/cart`, `/checkout`, dan `VoucherSelectorModal`

- **Auto-Best `★ Paling Hemat`**:
  - Di `VoucherSelectorModal`, daftar dompet diurutkan otomatis dengan pemenang penghematan terbesar di posisi teratas berlabel `★ Paling Hemat`; voucher yang kuota pakainya habis otomatis ditandai **`Kuota Habis`** & tidak bisa dipilih.
  - Badge jumlah voucher pada `VoucherCardTrigger` di `/cart` & `/checkout` mengecualikan voucher yang `isUsed` maupun `isVoucherRedeemExhausted`.
  - Di `/cart`, jika belum ada voucher terpasang tetapi ada voucher eligible di dompet, tampil banner 1-klik *"Hemat Rp X dengan KODE — Pakai"*.
- **1-Click Claim & Pakai**: Di bagian bawah `VoucherSelectorModal`, voucher publik aktif yang belum diklaim (dan belum `isClaimFull`/`isExhausted`) langsung bisa diklaim dan dipilih dalam 1 klik tanpa meninggalkan checkout.
- **Upsell AOV Progress Bar**: Voucher yang belum memenuhi `minPurchase` atau kategori menampilkan progress bar + tombol deep-link *"Tambah Produk →"* menuju `/shop?category={slug}` (atau `/shop`).
- **Debounced Zero-Trust Validation & Auto-Recovery di `/checkout`**: Setiap perubahan voucher atau item memicu `POST /api/vouchers/validate` (debounce 300ms). Jika saat klik *"Bayar Sekarang"* terjadi race condition kuota habis (`VOUCHER_QUOTA_EXHAUSTED`), `/checkout` otomatis membersihkan pilihan voucher, menampilkan toast *"Kuota Voucher Sudah Habis"*, dan me-refetch dompet voucher.
- **Transparansi S&K (`VoucherTermsModal`)**: Mencantumkan eksplisit aturan **1 transaksi = 1 voucher (tidak dapat digabung)**, **siapa cepat dia dapat saat checkout**, basis minimal belanja, dan kebijakan pembatalan/refund prorata.

---

## 5. Referensi Terkait

- [API Vouchers & Promos](../30-api-reference/vouchers-and-promos.md)
- [Siklus Hidup Voucher & Keamanan Promo](../20-business-flows/vouchers-and-promo-security.md)
- [Integrasi Frontend B2B Admin & Vendor](./b2b-admin-voucher-management-ui.md)
