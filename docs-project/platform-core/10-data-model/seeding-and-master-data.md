---
title: Panduan Operasional Seeding & Master Data Baseline
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - scripts/seed/run-all.ts
  - scripts/seed/seed-user.ts
  - scripts/seed/seed-user-regions.ts
  - scripts/seed/seed-vendor.ts
  - scripts/seed/seed-product.ts
  - scripts/seed/seed-order.ts
  - scripts/seed/seed-review.ts
  - scripts/seed/seed-blog.ts
  - scripts/seed/copy-seeds.mjs
  - scripts/seed/fixtures/indonesia-regions.json
  - scripts/push-schemas.mjs
  - scripts/migrate/02-full-permission-taxonomy.ts
  - infra-monolith/docker-compose.yml
  - docker-entrypoint.sh
  - package.json
---

# Panduan Operasional Seeding & Master Data Baseline

Dokumen ini adalah referensi terverifikasi kode untuk seluruh proses *database seeding*, akun pengujian QA, voucher resmi, konvensi aset gambar, resep penambahan data seed, serta catatan jujur mengenai 9 ketidaksesuaian (*drift/bugs*) aktual yang ditemukan pada skrip `scripts/seed/*` dan `scripts/push-schemas.mjs`.

---

## 1. Filosofi Seeding: Master Data vs Transaksional (*Zero-Pollution*)

Larisin Monolith memisahkan data awal menjadi dua kategori:

- **Master Data (Di-seed secara Idempotent)**: Pengguna & RBAC (`60` user, `8` role, `56` permission unik), Master Wilayah Indonesia offline, `30` Toko Vendor lengkap dengan rekening bank & kurir, `480` Produk + `44` Kategori + `5` Banner, `PlatformSettings` + `4` Voucher resmi, agregat rating & ulasan kurasi, serta `25` artikel blog MDX.
- **Transactional Data (Dibiarkan Bersih / *Zero-Pollution*)**: Keranjang (`Cart`), Pesanan (`ParentOrder`/`SubOrder`), Pembayaran & Refund (`Payment`), Percakapan (`Chat`), dan Notifikasi (`Notification`).

### Mengapa Pesanan & Pembayaran Tidak Di-seed?

1. **Integritas Midtrans Sandbox**: Transaksi dan Snap Token Midtrans bersifat *stateful* dengan kedaluwarsa ketat (15–60 menit). Memalsukan record `Payment` lokal akan memicu `404 Transaction Not Found` saat frontend berinteraksi dengan API Midtrans.
2. **Validasi Event-Driven Otentik**: Demo QA selalu menguji alur riil: Checkout → Potong stok & klaim voucher → Bayar via Midtrans Simulator → Webhook memicu `payment.success` → Update status pesanan & dompet penjual.

> [!WARNING] Implementation Note — Pengecualian Aktual terhadap Prinsip Zero-Pollution
> Meskipun dokumentasi legacy mengklaim seluruh data operasional bersih, verifikasi kode menunjukkan dua pengecualian nyata:
>
> - `scripts/seed/seed-vendor.ts` mengisi tabel operasional `walletTransaction`, `withdrawal`, `shopStaffInvitation`, dan `shopActivityLog` selain master toko.
> - `scripts/seed/seed-review.ts` mengisi `reviewEligibility`, `review` (`8` ulasan), `reviewMedia`, dan `reviewComment` selain `productRatingAggregate`.
>
> Sementara 3 database lainnya (`larisin_payments`, `larisin_chats`, `larisin_notifications`) serta tabel `Cart`/`ParentOrder`/`SubOrder` di `larisin_orders` benar-benar dibiarkan kosong.

---

## 2. Pipeline 9 Database & 7 Skrip Seeder (`scripts/seed/run-all.ts`)

```mermaid
flowchart LR
  S1["1. seed-user.ts<br/>(larisin_users)<br/>60 users, 8 roles, 56 perms"]
  S2["2. seed-user-regions.ts<br/>(larisin_users)<br/>38 prov, 38 kota, 49 kec, 31 kel"]
  S3["3. seed-vendor.ts<br/>(larisin_vendors)<br/>30 shops, bank, kurir, wallet"]
  S4["4. seed-product.ts<br/>(larisin_products)<br/>44 kat, 5 banner, ~480 produk"]
  S5["5. seed-order.ts<br/>(larisin_orders)<br/>PlatformSettings, 4 voucher"]
  S6["6. seed-review.ts<br/>(larisin_reviews)<br/>8 ulasan & rating agregat"]
  S7["7. seed-blog.ts<br/>(larisin_blogs)<br/>25 artikel MDX & embeds"]
  Clean["3 DB Sengaja Bersih:<br/>larisin_payments<br/>larisin_chats<br/>larisin_notifications"]

  S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7
```

| Urutan | Skrip | Target DB | Isi Utama Terverifikasi Kode |
|---:|---|---|---|
| 1 | `seed-user.ts` | `larisin_users` | `60` akun user, `8` role, `56` permission unik (`39` global + `19` tenant dengan 2 overlap: `promotion:manage`, `report:read`), alamat pengiriman buyer |
| 2 | `seed-user-regions.ts` | `larisin_users` | Membaca `fixtures/indonesia-regions.json`: **`38` provinsi, `38` kabupaten/kota, `49` kecamatan, `31` kelurahan** (< 2 detik offline) |
| 3 | `seed-vendor.ts` | `larisin_vendors` | `30` toko (`shp_vendor_001` s.d. `shp_vendor_030`), `ShopBankAccount`, `ShopCourier`, `SellerWallet`, `ShopMember`, plus sampel `WalletTransaction`, `Withdrawal`, `ShopStaffInvitation`, `ShopActivityLog` |
| 4 | `seed-product.ts` | `larisin_products` | `44` kategori (`cat_*`), `5` hero banner (`bnr_*`), `~480` produk (16 produk × 30 toko) beserta varian JSON dinamis & skor Bayesian |
| 5 | `seed-order.ts` | `larisin_orders` | `PlatformSettings` (`id: 'global'`), `4` voucher resmi, dan klaim otomatis `UserVoucher` untuk `usr_buyer_001` & `usr_buyer_002` |
| 6 | `seed-review.ts` | `larisin_reviews` | `8` ulasan terkurasi (`CURATED_REVIEWS`), `ReviewEligibility`, `ReviewMedia`, `ReviewComment`, dan `ProductRatingAggregate` |
| 7 | `seed-blog.ts` | `larisin_blogs` | `25` artikel MDX kaya konten, kategori blog, tag, dan *product embeds* |
| — | *(Tidak ada skrip)* | `larisin_payments`, `larisin_chats`, `larisin_notifications` | Sengaja dibiarkan kosong (*Zero-Pollution*) |

---

## 3. Cara Menjalankan Seeding (Lokal CLI, Windows PowerShell, & Docker)

### 3.1 Full Seeding & Selective Seeding (Lokal)

`package.json:15` mendefinisikan `"seed": "npx tsx --env-file=.env scripts/seed/run-all.ts"`. Rata-rata eksekusi penuh **25–40 detik**.

```bash
# Full seeding seluruh 7 skrip (sudah otomatis memuat .env)
npm run seed

# Selective / granular seeding via filter kata kunci pada run-all.ts
npm run seed -- regions
npm run seed -- vendor product
npm run seed -- order
npm run seed -- --only=user,regions
```

### 3.2 Menjalankan Skrip Secara Standalone (Wajib `--env-file=.env`!)

> [!WARNING] Implementation Note — Standalone Run Wajib `--env-file=.env`
> Tidak satu pun skrip di `scripts/seed/*.ts` mengimpor `dotenv/config`. Jika Anda menjalankan `npx tsx scripts/seed/seed-vendor.ts` **tanpa** `--env-file=.env`, skrip akan mengabaikan `.env` dan jatuh ke URL fallback hardcoded (`localhost:5433`). Gunakan selalu `--env-file=.env` (dan `npx.cmd` di Windows PowerShell bila terhalang ExecutionPolicy `.ps1`):

```powershell
# Windows PowerShell (aman dari restriksi ExecutionPolicy .ps1)
npx.cmd tsx --env-file=.env scripts/seed/run-all.ts --only=user,regions
npx.cmd tsx --env-file=.env scripts/seed/seed-user-regions.ts
npx.cmd tsx --env-file=.env scripts/seed/seed-vendor.ts
npx.cmd tsx --env-file=.env scripts/seed/seed-product.ts
npx.cmd tsx --env-file=.env scripts/seed/seed-order.ts
```

### 3.3 Seeding di Dalam Container Docker (`infra-monolith/docker-compose.yml`)

```bash
# Full seeding di container app (tidak perlu Node.js di host)
docker compose -f infra-monolith/docker-compose.yml exec app npm run seed

# Selective seeding di container app
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts regions
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts vendor product
docker compose -f infra-monolith/docker-compose.yml exec app npx tsx scripts/seed/run-all.ts --only=order
```

Untuk seeding otomatis saat container `app` pertama kali boot, ubah flag di `infra-monolith/docker-compose.yml:69-70` (default repo: `AUTO_MIGRATE=true`, `AUTO_SEED=false`):

```yaml
environment:
  - AUTO_MIGRATE=true
  - AUTO_SEED=true
```

---

## 4. Matriks Akun QA Master, Voucher Resmi & `PlatformSettings`

### 4.1 Akun QA Master (Seluruhnya Menggunakan Password: `Password123!`)

| Kelompok Peran | Jumlah | Contoh Email / ID Terverifikasi di `seed-user.ts` | Keterangan |
|---|---:|---|---|
| **Super Admin (Platform)** | 5 | `admin@larisin.com` (`usr_admin_001`), `ops.lead@larisin.com` (`usr_admin_002`), `finance.lead@larisin.com` (`usr_admin_003`), `cs.supervisor@larisin.com` (`usr_admin_004`), `content.lead@larisin.com` (`usr_admin_005`) | Akses penuh Admin Portal B2B |
| **Vendor Owner (Pemilik Toko)** | 30 | `owner.gadgeton@larisin.com` (`usr_vendor_001`), `owner.istore@larisin.com` (`usr_vendor_002`), `owner.rogrepublic@larisin.com` (`usr_vendor_003`), `owner.audiopro@larisin.com` (`usr_vendor_004`), `owner.batikkeraton@larisin.com` (`usr_vendor_005`), ... s.d. `usr_vendor_030` | Masing-masing memiliki 1 toko aktif (`shp_vendor_001` s.d. `shp_vendor_030`) |
| **Vendor Staff (Staf Toko)** | 5 | `staff.gadgeton@larisin.com` (`usr_staff_001`), `gudang.gadgeton@larisin.com` (`usr_staff_002`), `cs.gadgeton@larisin.com` (`usr_staff_003`), `finance.gadgeton@larisin.com` (`usr_staff_004`), `staff.istore@larisin.com` (`usr_staff_005`) | Pengujian RBAC tenant multi-peran (Admin Toko, Gudang, CS, Keuangan) |
| **Customer (Pembeli B2C)** | 20 | `budi.santoso@gmail.com` (`usr_buyer_001`), `siti.rahma@yahoo.com` (`usr_buyer_002`), `rizky.pratama@gmail.com`, `anisa.fitri@gmail.com`, `hendra.wijaya@gmail.com`, ... (20 akun) | `usr_buyer_001` & `usr_buyer_002` sudah punya alamat default & 4 voucher terklaim |

### 4.2 Daftar 4 Voucher Resmi (`scripts/seed/seed-order.ts`)

| Kode Voucher | Potongan | Minimum Belanja | Kuota | Masa Berlaku (dari waktu seed) |
|---|---:|---:|---:|---|
| `GADGETON50K` | Rp 50.000 | Rp 1.000.000 | 1.000 | +180 hari |
| `PROMO100K` | Rp 100.000 | Rp 2.000.000 | 500 | +180 hari |
| `ONGKIRFREE` | Rp 20.000 | Rp 150.000 | 2.000 | +365 hari |
| `SUPERDEAL2026` | Rp 150.000 | Rp 3.000.000 | 300 | +180 hari |

### 4.3 Konfigurasi `PlatformSettings` (`id: 'global'`)

- `platformName`: `'Larisin B2B & B2C Marketplace'`
- `contactEmail`: `'ops@larisin.com'`
- `commissionRate`: `2.0` (komisi platform 2%)
- `minWithdrawal`: `Rp 100.000`
- `maintenanceMode`: `false`
- `maxStaffPerShop`: `15` · `maxCustomRolesPerShop`: `5` · `staffInviteExpiryHours`: `48` · `shopAuditRetentionDays`: `180`

---

## 5. Standar Aset Gambar 6-Domain (Unsplash CDN)

Seluruh URL gambar seed mengikuti format standar:

```text
https://images.unsplash.com/photo-[ID]?auto=format&fit=crop&w=[WIDTH]&q=80
```

| Domain / Kolom Model | Rasio Aspek | Lebar (`w`) | Panduan Visual |
|---|---|---:|---|
| Foto Profil User (`Profile.profileImage`) | `1:1` | `400` | Potret profesional atau kasual bersih |
| Logo Toko (`Shop.logoUrl`) | `1:1` | `400` | Simbol brand, tipografi toko, atau logo minimalis |
| Banner Toko (`Shop.bannerUrl`) | `3:1` | `1200` | Etalase toko, interior modern, atau workshop |
| Galeri Produk (`ProductImage.url`) | `1:1` | `800` | Foto produk berlatar bersih (*studio/neutral background*) |
| Banner Hero Carousel (`Banner.imageUrl`) | `16:6` | `1920` | Foto promosi kampanye e-commerce modern |
| Thumbnail Artikel Blog (`Article.thumbnailUrl`) | `16:9` | `1200` | Foto editorial sesuai topik tulisan |

---

## 6. 5 Resep Praktis Penambahan & Pembaruan Data Seed

Semua skrip memakai `upsert()` (*idempotent*): aman dijalankan berulang kali tanpa duplikasi.

1. **Kasus 1 — Menambah Permission Baru**: Edit `globalPermissions` atau `tenantPermissions` serta `rolesList` di `scripts/seed/seed-user.ts`, lalu jalankan `npx tsx --env-file=.env scripts/seed/seed-user.ts`.
2. **Kasus 2 — Menambah Toko / Vendor Baru**: Tambahkan akun vendor di `scripts/seed/seed-user.ts` dan objek toko baru (`shp_vendor_031`, `usr_vendor_031`, info bank, saldo awal) ke array `DEV_SHOPS` di `scripts/seed/seed-vendor.ts`, lalu jalankan `npm run seed -- user vendor`.
3. **Kasus 3 — Mengubah Komisi Platform atau Batas Penarikan**: Ubah `commissionRate` atau `minWithdrawal` pada `prisma.platformSettings.upsert()` di `scripts/seed/seed-order.ts`, lalu jalankan `npm run seed -- order`.
4. **Kasus 4 — Menambah Voucher Promo Baru**: Tambahkan objek ke array `OFFICIAL_VOUCHERS` di `scripts/seed/seed-order.ts`, lalu jalankan `npm run seed -- order`.
5. **Kasus 5 — Menambah Master Wilayah Indonesia**: Tambahkan entri ke array `provinces`, `regencies`, `districts`, atau `villages` di `scripts/seed/fixtures/indonesia-regions.json`, lalu jalankan `npm run seed -- regions`.

---

## 7. Walkthrough Demo Transaksi E2E Midtrans Sandbox

1. Jalankan backend: `npm run start:dev` (port `8010`).
2. Login sebagai pembeli demo di B2C storefront: `budi.santoso@gmail.com` / `Password123!`.
3. Akun sudah memiliki alamat default dan 4 voucher terklaim (termasuk `SUPERDEAL2026`).
4. Tambahkan produk toko (mis. dari GadgetOn) ke keranjang lalu lakukan checkout.
5. Selesaikan pembayaran di pop-up **Midtrans Snap Sandbox** menggunakan [Midtrans Payment Simulator](https://simulator.sandbox.midtrans.com/) (BCA VA / QRIS).
6. Webhook mengubah status pesanan menjadi `PROCESSING`; login sebagai `owner.gadgeton@larisin.com` / `Password123!` di Seller Center untuk mengemas (`PACKED`) dan mengirim (`SHIPPED`).

---

## 8. Audit Jujur: 9 Bug & Drift Terverifikasi pada Skrip Seed & Push

> [!WARNING] Implementation Note — 9 Temuan Aktual pada `scripts/seed/*`, `scripts/migrate/*`, & `scripts/push-schemas.mjs`
> Jangan mengasumsikan seluruh relasi lintas-DB pada seed data konsisten 100% sebelum 9 isu kode berikut diperbaiki:
>
> 1. **Broken Cross-DB Product IDs**: `seed-product.ts:1528` men-generate ID dengan padding 3 digit untuk nomor toko (`prd_v001_001`), sedangkan `seed-review.ts` dan `seed-blog.ts` mereferensikan format tanpa leading zero (`prd_v1_001`, `prd_v5_001`, `prd_v9_001`), dan `seed-vendor.ts` mereferensikan `prd_dev_001`. Akibatnya, ulasan & embed blog seed tidak cocok dengan produk aktual di `larisin_products`!
> 2. **Fake Hardcoded `roleId` di `seed-vendor.ts`**: `seed-vendor.ts` mengisi `ShopMember.roleId` dengan string statis (`'role_vendor_owner'`, `'role_admin_toko'`, `'role_operasional_gudang'`, `'role_layanan_pelanggan'`, `'role_keuangan_toko'`) alih-alih UUID `Role.id` riil yang dihasilkan `seed-user.ts`.
> 3. **Atribusi `createdByUserId` di `seed-product.ts`**: Baris `1565` & `1588` menetapkan `createdByUserId: shopId === 'shp_vendor_001' ? 'usr_staff_001' : 'usr_vendor_001'`, sehingga seluruh 464 produk milik toko `002` s.d. `030` diatribusikan ke `usr_vendor_001`!
> 4. **Kontradiksi Zero-Pollution**: `seed-vendor.ts` mengisi `walletTransaction`/`withdrawal`/`shopActivityLog` dan `seed-review.ts` mengisi `review`/`reviewEligibility`/`reviewComment` meskipun klaim umum mengatakan tabel operasional kosong.
> 5. **Standalone Seed Tanpa `--env-file=.env`**: Menjalankan `npx tsx scripts/seed/seed-*.ts` langsung tanpa `--env-file=.env` tidak memuat `.env` dan diam-diam memakai fallback hardcoded `localhost:5433`.
> 6. **Jumlah Wilayah di `indonesia-regions.json`**: Berisi **`38` provinsi, `38` kabupaten/kota, `49` kecamatan, `31` kelurahan** (sampel kurasi cepat), bukan data penuh BPS Indonesia (`514` kab/kota, `7.285` kecamatan).
> 7. **Super Admin Mendapat `UserRole` Customer**: `seed-user.ts:2197-2203` selalu menautkan role `Customer` kepada seluruh 60 user termasuk 5 akun `SUPER_ADMIN`.
> 8. **Tag `'btag_review'` Hilang & Duplikasi `shippingGatewayCityId: '444'`**: `seed-blog.ts:97` mereferensikan `'btag_review'` yang tidak ada di master tag, dan `indonesia-regions.json` menetapkan `shippingGatewayCityId: "444"` untuk **Kota Surakarta (Solo)** sekaligus **Kota Surabaya**.
> 9. **Drift Skrip Migrasi, Copy-Seeds Obsolete, & Destructive Push**: `scripts/migrate/02-full-permission-taxonomy.ts` hanya menyinkronkan 4 role dasar (vs 8 role di `seed-user.ts`); `scripts/seed/copy-seeds.mjs` adalah skrip obsolete yang mengarah ke folder eksternal `../microservice-larisin`; dan `scripts/push-schemas.mjs:38,44-46` menjalankan `--accept-data-loss` serta menangkap error tanpa memanggil `process.exit(1)` (tetap keluar dengan exit code `0` walau gagal!).

---

## Referensi Silang

- [Alur Fresh Bootstrap & Docker Seeding](../20-business-flows/fresh-bootstrap-and-docker-seeding.md)
- [Referensi Testing & Scripts](../50-guides/testing-and-scripts-reference.md)
- [Katalog RBAC & Permission (`user-module`)](../../user-module/40-security/permission-catalog.md)
