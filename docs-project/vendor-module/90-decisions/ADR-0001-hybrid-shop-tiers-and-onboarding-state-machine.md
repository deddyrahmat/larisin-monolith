---
title: "ADR-0001: Model Hybrid Shop Tiers (ACTIVE_BASIC -> ACTIVE_VERIFIED), Onboarding State Machine & Role Reconciler"
module: vendor-module
doc_type: adr
status: accepted
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/vendor-role.reconciler.ts
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/presenter/shop.presenter.ts
  - src/prisma/vendor/schema.prisma
---

# ADR-0001: Model Hybrid Shop Tiers (`ACTIVE_BASIC` → `ACTIVE_VERIFIED`), Onboarding State Machine & Role Reconciler

---

## Context and Problem Statement

Pada awal pengembangan Larisin, pendaftaran toko memiliki dua masalah utama yang berdampak pada pertumbuhan penjual (*merchant acquisition*) sekaligus reliabilitas teknis:

1. **Hambatan Aktivasi Penjual**: Jika toko baru dibekukan total hingga admin memverifikasi KTP secara manual, calon penjual kehilangan momentum saat ingin mengatur etalase dan mengenal Seller Center. Sebaliknya, jika seluruh akses pencairan dana langsung dibuka tanpa verifikasi KYC, platform terekspos risiko penipuan dan pencucian uang.
2. **Fragmentasi Status & Inkonsistensi Lintas Database**: Data `Shop` berada di PostgreSQL `larisin_vendors`, sedangkan penugasan role `Vendor Owner` berada di PostgreSQL `larisin_users`. Tanpa *state machine* terpusat dan mekanisme kompensasi/rekonsiliasi, kegagalan sinkronisasi role menghasilkan toko yatim (*orphan shop*), sementara B2C Storefront dan B2B Seller Center menurunkan status penjual dari sumber data yang berbeda-beda (memicu insiden 2026-10-03).

Bagaimana merancang model status toko, kontrak onboarding, dan sinkronisasi role lintas database agar aktivasi penjual tetap mulus, aman secara finansial, dan memiliki satu sumber kebenaran?

---

## Decision Drivers

- **Time-to-First-Experience yang cepat**: Penjual yang baru mendaftar harus segera bisa masuk ke Seller Center tanpa menunggu antrean manual admin.
- **Mitigasi risiko finansial pra-KYC**: Toko yang belum terverifikasi KYC harus dibatasi eksposur pencairan dananya.
- **Single Source of Truth untuk B2C & B2B**: Seluruh klien frontend harus menerima status onboarding deterministik dari satu fungsi kebijakan backend.
- **Ketahanan lintas database (2 DB berbeda)**: Kegagalan sementara pada `USER_CONTRACT` tidak boleh meninggalkan data toko tanpa role `Vendor Owner`.

---

## Considered Options

- **Opsi 1**: *Strict Pre-Approval Gate* — Toko baru berstatus `PENDING_APPROVAL` dan penjual diblokir total dari Seller Center sampai Admin menyetujui KYC.
- **Opsi 2**: *Hybrid Shop Tiers* (`ACTIVE_BASIC` dengan limit penarikan `Rp 5.000.000/bulan` → `ACTIVE_VERIFIED` tanpa batas bulanan) dipadukan dengan `VendorOnboardingPolicy` terpusat (`GET /api/v1/vendors/me/onboarding`) dan `VendorRoleReconciler` (*compensate-on-register + self-heal-on-read*).
- **Opsi 3**: *Full Open Registration Tanpa Verifikasi KYC* — Semua toko langsung `ACTIVE_VERIFIED` dengan penarikan dana tak terbatas.

---

## Decision Outcome

Opsi terpilih: **Opsi 2 — Hybrid Shop Tiers + `VendorOnboardingPolicy` + `VendorRoleReconciler`**.

### Detail Implementasi Berjalan

1. **Hybrid Tier & Wallet Limit**:
   - Saat `VendorService.registerShop()` berhasil, toko langsung dibuat dengan `status = ACTIVE_BASIC`, `verificationStatus = PENDING_REVIEW` (karena `ktpUrl` wajib), serta `SellerWallet` bertier `BASIC` dengan `monthlyWithdrawalLimit = 5000000` (`Rp 5.000.000`).
   - Ketika Admin menyetujui verifikasi via `PUT /api/v1/vendors/:shopId/verify` (`action: 'APPROVE'`) atau `PUT /api/v1/vendors/:shopId/approve` (`status: 'ACTIVE_VERIFIED'`), transaksi Prisma atomik menaikkan `Shop.status = ACTIVE_VERIFIED`, `verificationStatus = VERIFIED`, `SellerWallet.tier = VERIFIED`, dan `monthlyWithdrawalLimit = null` (*unlimited*).
2. **Centralized `VendorOnboardingPolicy`**:
   - Fungsi murni `resolveOnboarding(shop)` di `src/modules/vendor/domain/vendor-onboarding.policy.ts` memetakan kondisi toko menjadi 6 state kanonik (`NOT_REGISTERED`, `KYC_REQUIRED`, `KYC_PENDING`, `KYC_REJECTED`, `VERIFIED`, `SUSPENDED`), `nextAction`, dan `sellerCenterEligible`.
   - Diekspos melalui `GET /api/v1/vendors/me/onboarding` yang selalu mengembalikan HTTP `200 OK` (termasuk pewarisan status untuk `ShopMember` aktif) serta dipasangkan dengan `toOwnerShopSummary()` untuk menghindari kebocoran kolom mentah.
3. **Compensating Saga & Self-Healing via `VendorRoleReconciler`**:
   - Saat registrasi, `roleReconciler.ensureOwnerRole(ownerId, shop.id)` dipanggil segera setelah `shop.create`. Jika gagal, backend melakukan **kompensasi** menghapus `sellerWallet` dan `shop` lalu melempar `503 VENDOR_ROLE_SYNC_FAILED` agar tidak ada toko yatim.
   - Saat `GET /api/v1/vendors/me/onboarding` dipanggil oleh pemilik toko, `ensureOwnerRole` dijalankan kembali secara idempoten (*self-healing*) sehingga ketidaksinkronan role historis otomatis diperbaiki.
   - Registrasi juga dilindungi `Idempotency-Key` pada Redis (`idem:vendor-register:{ownerId}:{key}`, TTL 24 jam) dan `409 VENDOR_ALREADY_REGISTERED` yang membawa payload `details.onboarding`.

### Positive Consequences

- Penjual baru langsung dapat masuk ke Seller Center melalui SSO dan mulai menyiapkan profil/kurir sementara KYC ditinjau.
- Eksposur risiko finansial akun belum terverifikasi dirancang dibatasi tegas maksimal `Rp 5.000.000/bulan` (di luar syarat buffer Rp 600.000; *lihat Implementation Note di bawah mengenai celah kode aktual pada asimetri upgrade KYC satu arah dan `monthlyWithdrawnAmount`*).
- B2C Storefront dan B2B Seller Center berbagi satu sumber kebenaran deterministik tanpa *divergent business logic* di frontend.
- Toko yatim tanpa role `Vendor Owner` tercegah saat registrasi dan dapat pulih otomatis saat pembacaan onboarding.

### Negative Consequences

- Memerlukan koordinasi kompensasi manual lintas dua database PostgreSQL (`larisin_vendors` dan `larisin_users`) karena tidak ada *distributed two-phase commit (2PC)*.
- Pemanggilan `ensureOwnerRole` di jalur baca `getMyOnboarding` menambah satu panggilan in-process `USER_CONTRACT.hasTenantRole()` pada setiap request onboarding pemilik toko.

> [!WARNING] Implementation Note
>
> 1. **Checklist & Kompensasi Registrasi**: Field `checklist` pada response `GET /api/v1/vendors/me/onboarding` saat ini masih mengembalikan array kosong `[]` di `VendorService.getMyOnboarding()` L227. Selain itu, metode kompensasi pasca-gagal role sync menghapus `sellerWallet` lalu `shop` secara sekuensial (bukan dalam satu transaksi Prisma, dan jika proses crash tepat sebelum kompensasi, rekonsiliasi tetap mengandalkan *self-healing* pada baca berikutnya).
> 2. **Asimetri Race Condition KYC `APPROVE`/`REJECT` & `monthlyWithdrawnAmount`**: Pada kode berjalan, `verifyShop()` dan `approveShop()` belum memiliki *optimistic locking* / guard transisi status dan hanya menaikkan `SellerWallet` **satu arah** (`BASIC` → `VERIFIED`); cabang `REJECT` maupun `approveShop(ACTIVE_BASIC/SUSPENDED)` **tidak pernah** menurunkan `SellerWallet` kembali ke `BASIC` (`Rp 5.000.000`). Karena `WithdrawalService` hanya memeriksa `wallet.tier` (tidak memeriksa `shop.verificationStatus`) dan belum meng-increment `monthlyWithdrawnAmount`, review paralel `APPROVE` + `REJECT` dapat meninggalkan toko `REJECTED`/`ACTIVE_BASIC` dengan dompet `VERIFIED` tanpa batas bulanan. Detail remediasi tercatat di [Security Backlog](../40-security/security-controls.md).

---

## Pros and Cons of the Options

### Opsi 1: Strict Pre-Approval Gate

- **Pro**: Nol risiko operasional atau transaksi dari akun yang belum diverifikasi KYC.
- **Kontra**: *Drop-off* registrasi penjual tinggi karena merchant harus menunggu 1–2 hari kerja hanya untuk membuka dashboard Seller Center; tidak selaras dengan standar onboarding Shopee/Tokopedia modern.

### Opsi 2: Hybrid Shop Tiers + OnboardingPolicy + RoleReconciler (Terpilih)

- **Pro**: Keseimbangan optimal antara kecepatan aktivasi penjual dan mitigasi risiko finansial; kontrak frontend sederhana dan tahan *desync*; mendukung *self-healing* lintas DB.
- **Kontra**: Menambah kompleksitas dua tier wallet (`BASIC` vs `VERIFIED`) dan logika kompensasi lintas modul.

### Opsi 3: Full Open Registration Tanpa Verifikasi KYC

- **Pro**: Implementasi paling sederhana tanpa antrean verifikasi admin.
- **Kontra**: Melanggar prinsip KYC/AML e-commerce dan membuka celah penipuan penarikan dana massal.
