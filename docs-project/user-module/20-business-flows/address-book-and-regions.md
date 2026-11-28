---
title: Alur Buku Alamat & Data Master Wilayah
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/address/address.service.ts
  - src/modules/address/address.controller.ts
  - src/modules/address/dto/create-address.dto.ts
  - src/modules/regions/regions.service.ts
  - src/modules/regions/regions.controller.ts
---

# Alur Buku Alamat & Data Master Wilayah

Dokumen ini menjelaskan dua alur saling terkait pada proses pengelolaan alamat pengiriman pembeli di Larisin: (1) kaskade seleksi data master wilayah Indonesia 4-tingkat Kemendagri dengan **In-Memory Master Reference Cache** & fallback otomatis (`DATABASE` → `PROXY`), serta (2) manajemen buku alamat pengiriman (`AddressService`) termasuk isolasi kepemilikan anti-IDOR dan perilaku penetapan alamat utama (`isDefault`).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan formulir alamat pengiriman yang cepat (sub-milidetik tanpa ketergantungan *single-point-of-failure* pada API eksternal saat checkout), menyimpan `shippingGatewayCityId` untuk kesiapan integrasi logistik & pencocokan kota pada kalkulator ongkir, serta mengisolasi buku alamat secara ketat per pengguna.
- **Aktor Terlibat**:
  - **Pengunjung / Pembeli (`RegionsController`)**: Mengakses 4 endpoint publik kaskade wilayah (tanpa `JwtAuthGuard`) saat mengisi formulir alamat atau simulasi ongkos kirim.
  - **Pengguna Terautentikasi (`AddressController`)**: Mengelola daftar alamat pengiriman pribadinya melalui `JwtAuthGuard` (`req.user.sub`).
  - **Modul Checkout / Order (`USER_CONTRACT.getUserDefaultAddress`)**: Membaca alamat utama pengguna (`isDefault: true`) saat inisiasi checkout.
- **Prakondisi**:
  - Seluruh endpoint `/api/v1/address/*` wajib menyertakan Access Token JWT valid (`JwtAuthGuard`).
  - Env `REGION_DATA_SOURCE`: default **`DATABASE`** (menggunakan tabel lokal `regions_provinces`, `regions_regencies`, `regions_districts`, `regions_villages` pada database `larisin_users` yang memodelkan hierarki penuh Kemendagri 38 provinsi / 514 kab/kota / 7.285 kecamatan; **catatan seed lokal**: fixture offline `scripts/seed/fixtures/indonesia-regions.json` saat ini menyemai subset terkurasi sebanyak **38 provinsi, 38 kab/kota [seluruhnya memiliki `shippingGatewayCityId`], 49 kecamatan, dan 31 kelurahan**). Dapat diubah ke `'PROXY'` untuk memaksa pembacaan langsung dari `https://wilayah.id/api`.

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Kaskade Wilayah Indonesia & In-Memory Master Cache

```mermaid
sequenceDiagram
    autonumber
    actor User as Pembeli (Form Alamat)
    participant RegCtrl as RegionsController (Publik)
    participant RegSvc as RegionsService
    participant Mem as In-Memory Cache (< 1 MB)
    participant DB as PostgreSQL (larisin_users)
    participant Proxy as wilayah.id API (Fallback)

    User->>RegCtrl: GET /api/v1/regions/provinces
    RegCtrl->>RegSvc: getProvinces()
    RegSvc->>Mem: Cek provincesCache
    alt Cache HIT
        Mem-->>User: 200 OK (Sub-milidetik, 0 query DB)
    else Cache MISS
        alt REGION_DATA_SOURCE === "DATABASE" (Default)
            RegSvc->>DB: regionProvince.findMany({ orderBy: { name: "asc" } })
            alt Data tersedia di DB
                DB-->>RegSvc: 38 Provinsi
                RegSvc->>Mem: Simpan ke provincesCache
                RegSvc-->>User: 200 OK
            else DB kosong / error
                RegSvc->>Proxy: GET https://wilayah.id/api/provinces.json
                Proxy-->>RegSvc: data[]
                RegSvc->>Mem: Simpan ke provincesCache
                RegSvc-->>User: 200 OK
            end
        else REGION_DATA_SOURCE === "PROXY"
            RegSvc->>Proxy: GET https://wilayah.id/api/provinces.json
            Proxy-->>User: 200 OK (dan memoize di Mem)
        end
    end

    Note over User,RegCtrl: Pola identik berlanjut secara kaskade:
    User->>RegCtrl: GET /api/v1/regions/regencies/{provinceCode} (2 digit -> 4 digit)
    User->>RegCtrl: GET /api/v1/regions/districts/{regencyCode} (4 digit -> 6 digit)
    User->>RegCtrl: GET /api/v1/regions/villages/{districtCode} (6 digit -> 10 digit)
```

### 2.2 Pengelolaan Buku Alamat & Penetapan Alamat Utama

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna (JwtAuthGuard)
    participant Ctrl as AddressController
    participant Svc as AddressService
    participant DB as PostgreSQL (addresses)

    User->>Ctrl: POST /api/v1/address { label, fullName, phoneNumber, province, city, district, village, provinceCode?, cityCode?, districtCode?, villageCode?, shippingGatewayCityId?, postalCode, detail, isDefault? }
    Ctrl->>Svc: create(userId, dto)
    Svc->>DB: user.findUnique({ where: { id: userId } })
    opt dto.isDefault === true
        Svc->>DB: address.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } })
    end
    Svc->>DB: address.create({ data: { userId, ...dto } })
    Ctrl-->>User: 201 Created (AddressEntity)

    User->>Ctrl: PATCH /api/v1/address/:id/default
    Ctrl->>Svc: setPrimaryAddress(id, userId)
    Svc->>DB: address.findFirst({ where: { id, userId } }) (Cek anti-IDOR)
    alt Alamat Tidak Ada / Milik User Lain
        Svc-->>User: 404 NOT_FOUND
    else Milik User
        Svc->>DB: address.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } })
        Svc->>DB: address.update({ where: { id }, data: { isDefault: true } })
        Ctrl-->>User: 200 OK (AddressEntity)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Master Wilayah Indonesia (`RegionsService`)

1. **Hierarki 4 Tingkat Kode Kemendagri**:
   - **Provinsi (`provinceCode`)**: 2 digit (contoh: `31` — DKI Jakarta) — kapasitas skema 38 provinsi (seed lokal: 38 provinsi).
   - **Kabupaten/Kota (`cityCode` / `regencyCode`)**: 4 digit (contoh: `3174` / format kode yang tersimpan di DB) — kapasitas skema 514 kabupaten/kota (seed offline lokal `indonesia-regions.json`: 38 kab/kota terkurasi yang seluruhnya memiliki `shippingGatewayCityId`).
   - **Kecamatan (`districtCode`)**: 6 digit (contoh: `317401`) — kapasitas skema 7.285 kecamatan (seed offline lokal: 49 kecamatan).
   - **Kelurahan/Desa (`villageCode`)**: 10 digit (contoh: `3174011001`) — seed offline lokal: 31 kelurahan.
   - Selain kode wilayah, `CreateAddressDto` juga menyimpan **`shippingGatewayCityId`** (opsional) untuk memetakan alamat pengiriman ke ID kota/distrik pada gateway logistik (seperti RajaOngkir/Biteship) tanpa perlu *fuzzy matching* nama kota saat checkout.
2. **Strategi Cache & Fallback**:
   - Setiap level menyimpan cache in-memory di dalam instance `RegionsService` (`provincesCache`, `regenciesCache`, `districtsCache`, `villagesCache`) dengan jejak memori total `< 1 MB`.
   - Urutan resolusi: **In-Memory Cache → PostgreSQL Lokal (jika `REGION_DATA_SOURCE === 'DATABASE'`, default) → `https://wilayah.id/api` (fallback otomatis jika tabel DB belum di-seed atau query DB gagal)**.

> [!NOTE] Hubungan dengan Ongkir Dummy OrderModule
> Pada jalur multi-store checkout aktif saat ini, backend `OrderModule` **belum** memanggil API HTTP live RajaOngkir/Biteship maupun membaca tabel wilayah 4-tingkat `UserModule` secara langsung. Sebagai gantinya, `OrderModule` menjalankan kalkulator ongkir dummy deterministik (`InternalShippingService`) yang hanya membandingkan kesamaan string (`origin !== destination`). Oleh karena itu:
>
> - Frontend **wajib** mengirim `address.shippingGatewayCityId` (bukan `cityCode` 4-digit Kemendagri) pada field `shippingAddressCityCode` saat memanggil `POST /api/v1/shipping/options` agar formatnya cocok dengan `Shop.shippingGatewayCityId`.
> - Jalur warisan *single-vendor* (`OrderService`) bahkan masih meneruskan teks nama kota (`addressData.city`) alih-alih `shippingGatewayCityId`.
> - Detail rumus dan perilaku kalkulator ongkir dapat dibaca di [Kalkulator Ongkos Kirim & Alur Pesanan Legacy (`order-module`)](../../order-module/20-business-flows/shipping-calculator-and-legacy-orders.md).

### 3.2 Operasi Buku Alamat (`AddressService`)

Daftar endpoint di `AddressController` (`/api/v1/address`, semua memakai `JwtAuthGuard`):

- `POST /api/v1/address` — Tambah alamat baru.
- `GET /api/v1/address` — Daftar seluruh alamat milik pengguna, diurutkan `isDefault DESC` (alamat utama selalu di paling atas).
- `GET /api/v1/address/default` — Mengambil alamat utama (`isDefault: true`), atau `null` bila belum ada.
- `GET /api/v1/address/:id` — Detail 1 alamat.
- `PATCH /api/v1/address/:id` & alias `PUT /api/v1/address/:id` — Ubah data alamat.
- `PATCH /api/v1/address/:id/default` — Jadikan alamat terpilih sebagai alamat utama.
- `DELETE /api/v1/address/:id` — Hapus alamat.

Aturan bisnis & isolasi:

1. **Anti-IDOR (*Ownership by Construction*)**: `userId` selalu diambil dari `req.user.sub || req.user.userId` hasil `JwtAuthGuard`, dan setiap query lookup (`findOne`, `update`, `remove`, `setPrimaryAddress`) menyaring `where: { id, userId }`. Jika alamat milik user lain, sistem mengembalikan **`404 NOT_FOUND`** sehingga eksistensi ID alamat orang lain tidak bocor.
2. **Alamat Pertama (`isDefault` Tidak Otomatis `true`)**: `AddressService.create()` hanya menonaktifkan alamat utama lain bila `dto.isDefault === true`, dan **tidak** otomatis mengubah alamat pertama menjadi `isDefault: true` jika field `isDefault` tidak dikirim (atau `false`). Oleh karena itu, frontend disarankan mencentang default `"Jadikan Alamat Utama"` secara otomatis saat pengguna belum punya alamat sama sekali.
3. **Menghapus Alamat Utama (`DELETE /api/v1/address/:id`)**: `AddressService.remove()` langsung menghapus baris alamat tanpa mempromosikan alamat lain menjadi `isDefault: true`. Setelah alamat utama dihapus, `GET /api/v1/address/default` mengembalikan `null` sampai pengguna menetapkan alamat utama baru.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| User mengakses/mengubah/menghapus alamat milik user lain (IDOR) | Query `findFirst({ where: { id, userId } })` mengembalikan `null` | `404 NOT_FOUND` | Tidak ada perubahan; tidak membocorkan eksistensi data |
| Membuat alamat untuk `userId` yang sudah dihapus di DB | `create()` memeriksa `user.findUnique()` | `400 USER_NOT_FOUND` | Alamat tidak dibuat |
| Membuat alamat pertama tanpa mengirim `isDefault: true` | Alamat tersimpan dengan `isDefault: false` | `201 Created` | `GET /address/default` mengembalikan `null` sampai diset |
| Menghapus alamat yang sedang berstatus `isDefault: true` | Baris terhapus; tidak ada auto-promosi ke alamat tersisa | `200 OK` | Pengguna / checkout perlu memilih alamat utama baru |
| Tabel wilayah lokal kosong / belum di-seed saat `REGION_DATA_SOURCE=DATABASE` | `RegionsService` otomatis fallback memanggil `https://wilayah.id/api` dan meng-cache hasilnya | `200 OK` | Layanan tetap berjalan; jika `wilayah.id` juga down → `500` |
| Kode provinsi/kabupaten tidak ditemukan saat mode `PROXY` | Upstream `wilayah.id` mengembalikan error HTTP | `500 INTERNAL_SERVER_ERROR` | Cache tidak ditulis untuk respons gagal |

> [!WARNING] Implementation Note: Mutasi `isDefault` di `AddressService` Bersifat Sekuensial (Non-Transaksional)
> Pada `src/modules/address/address.service.ts` (`create` baris 37–49, `update` baris 99–109, dan `setPrimaryAddress` baris 160–169), dua query (`address.updateMany({ isDefault: false })` diikuti `address.create`/`address.update({ isDefault: true })`) dijalankan secara **sekuensial tanpa `prisma.$transaction()`**. Jika terjadi kegagalan koneksi tepat di antara kedua query, pengguna sementara dapat tidak memiliki alamat utama (`0` alamat dengan `isDefault: true`), atau pada request paralel dua alamat bisa sama-sama berstatus `isDefault: true`. Membungkus operasi ini dalam `prisma.$transaction()` direkomendasikan sebagai perbaikan teknis berikutnya.

---

## 5. Concurrency & Race Conditions

1. **Dua Request `PATCH /address/:id/default` Paralel untuk Alamat Berbeda**:
   - Karena belum menggunakan `$transaction` atau partial unique index pada `(userId) WHERE isDefault = true`, dua klik cepat pada alamat A dan alamat B dapat berinterleaving sehingga keduanya berakhir dengan `isDefault: true`.
   - `findDefaultAddress()` menggunakan `findFirst({ where: { userId, isDefault: true } })`, sehingga checkout tetap menerima 1 alamat, namun konsistensi state sebaiknya diamankan dengan `$transaction`.
2. **Cache Stampede pada `RegionsService` Saat Cold Start**:
   - Saat aplikasi baru menyala dan beberapa request masuk serentak untuk `getProvinces()`, query DB bisa berjalan lebih dari sekali sebelum `provincesCache` terisi. Karena data wilayah bersifat *read-only* dan sangat kecil (< 1 MB), hal ini aman dan tidak merusak konsistensi.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: `AddressService` dan `RegionsService` tidak menulis ke `SecurityAuditService`.
- **Domain Events**: Meskipun terdapat komentar peninggalan migrasi `// Emit Kafka event` di `address.service.ts`, **tidak ada** event Kafka maupun `EventEmitter2` yang dipancarkan oleh `AddressService` saat ini.
- **Sinyal Monitoring Produksi**:
  - Log warning `Failed reading provinces/regencies/districts/villages from DB` dari `RegionsService` menandakan database master wilayah belum ter-seed atau bermasalah dan sistem jatuh ke fallback eksternal `wilayah.id`.

---

## 7. Referensi Silang

- Kontrak API Alamat & Wilayah: [API Reference — Address & Regions](../30-api-reference/address-and-regions.md)
- Skema Tabel `addresses` & `region_*`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrak Internal `getUserDefaultAddress`: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
