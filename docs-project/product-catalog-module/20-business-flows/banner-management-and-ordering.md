---
title: Manajemen Banner Promo, Pelacakan CTR & Pengurutan Hero Carousel
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/prisma/product-catalog/schema.prisma
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - scripts/seed/seed-user.ts
---

# Manajemen Banner Promo, Pelacakan CTR & Pengurutan Hero Carousel

## 1. Ringkasan, Aktor & Prasyarat

Alur ini mencakup seluruh operasional *Hero Banner* dan *Promo Carousel* pada beranda Storefront B2C Web serta Aplikasi Mobile: penyajian banner aktif dan terjadwal berlatensi rendah melalui *in-memory cache* 60 detik (`GET /api/v1/banners`), pelacakan klik CTR *fire-and-forget* (`POST`/`PATCH /api/v1/banners/:id/click` → `204`), serta manajemen CRUD Admin lengkap dengan auto-sequence (`GET /api/v1/admin/banners/next-sequence`) dan **Active Sequence Collision Guard**. Dokumen ini juga memuat spesifikasi *promotion-ready* `[Planned / RFC v1.0]` untuk pengurutan atomik `▲/▼` (`promo-banner-ordering-2026`).

- **Tujuan Bisnis**: Menyajikan kampanye promosi beranda (*Smart Aspect-Aware Hero*: rasio `16:6` untuk Desktop dan `2:1` untuk Mobile) dengan latensi minimal, mengukur efektivitas klik (*Click-Through Rate* / CTR), serta mencegah konflik nomor urut antar-banner aktif.
- **Aktor Terlibat**:
  - **Guest / Customer (Web B2C & Mobile)**: Mengambil daftar banner aktif/terjadwal dan mengirim sinyal klik banner.
  - **Platform Admin / Marketing (`promotion:read`, `promotion:manage`)**: Mengelola banner melalui Panel Admin (unggah media desktop/mobile, atur jadwal, urutan, status, dan pantau `clickCount`).
- **Prasyarat**:
  - Gambar banner telah diunggah lebih dahulu ke File Gateway melalui `POST /api/v1/admin/banners/media?target=desktop|mobile` (lihat [product-and-banner-media.md](./product-and-banner-media.md)).
  - Endpoint admin dilindungi `JwtAuthGuard` dan `PermissionsGuard` (`promotion:read` atau `promotion:manage`).

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut menggambarkan alur penyajian banner publik dengan cache 60 detik, pelacakan klik CTR, serta alur Admin CRUD dengan *Active Sequence Collision Guard*.

```mermaid
sequenceDiagram
    autonumber
    actor Visitor as "B2C Web / Mobile"
    actor Admin as "Platform Admin"
    participant Ctrl as "BannersController & Guards"
    participant Svc as "BannersService"
    participant Cache as "cachedActiveBanners (60s RAM)"
    participant DB as "PostgreSQL (larisin_products)"

    rect rgb(235, 245, 255)
        note over Visitor,DB: "Alur 1: Public Serving & CTR Tracking"
        Visitor->>Ctrl: "GET /api/v1/banners (alias: /promos, /api/banners, /api/promos)"
        Ctrl->>Svc: "getActiveBanners(query)"
        alt "isDefaultPublicActive && Cache Valid (< 60s)"
            Svc->>Cache: "Baca cachedActiveBanners.data"
            Cache-->>Svc: "Banner[]"
            Svc-->>Visitor: "200 OK (Array atau { data, meta } bila paginasi)"
        else "Cache Miss atau Expired"
            Svc->>DB: "banner.findMany(ACTIVE OR SCHEDULED in [startDate..endDate], orderBy sequence ASC)"
            DB-->>Svc: "Banner[]"
            Svc->>Cache: "Simpan cachedActiveBanners (expiresAt = now + 60s)"
            Svc-->>Visitor: "200 OK"
        end

        Visitor->>Ctrl: "POST atau PATCH /api/v1/banners/:id/click"
        Ctrl->>Svc: "trackClick(id)"
        Svc->>DB: "banner.update({ clickCount: { increment: 1 } }) [try/catch silent]"
        Ctrl-->>Visitor: "204 No Content"
    end

    rect rgb(245, 250, 235)
        note over Admin,DB: "Alur 2: Admin CRUD + Next Sequence + Collision Guard"
        Admin->>Ctrl: "GET /api/v1/admin/banners/next-sequence"
        Ctrl->>Svc: "getNextSequence()"
        Svc->>DB: "banner.findFirst(where: { status: 'ACTIVE' }, orderBy: { sequence: 'desc' })"
        Svc-->>Admin: "200 OK { lastActiveSequence, nextSequence }"

        Admin->>Ctrl: "POST /api/v1/admin/banners (atau PUT/PATCH /admin/banners/:id)"
        Ctrl->>Ctrl: "JwtAuthGuard -> PermissionsGuard (promotion:manage)"
        Ctrl->>Svc: "create() / update()"
        opt "targetStatus === 'ACTIVE'"
            Svc->>DB: "banner.findFirst({ status: 'ACTIVE', sequence [, id: not id] })"
            alt "Bentrok urutan aktif"
                Svc-->>Admin: "400 BAD_REQUEST (conflictingBannerId, conflictingTitle)"
            end
        end
        Svc->>DB: "banner.create() / banner.update()"
        Svc->>Cache: "invalidateCache() -> cachedActiveBanners = null"
        Svc-->>Admin: "201 Created / 200 OK"
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Penyajian Banner Publik (`GET /api/v1/banners`)

Endpoint tersedia melalui 4 alias rute: `/api/v1/banners` (kanonik), `/api/v1/promos`, `/api/v1/api/banners`, dan `/api/v1/api/promos`.

1. **Deteksi Mode Paginasi**: `isPaginated` bernilai `true` bila minimal satu parameter `page`, `limit`, `search`, `status`, `sortBy`, atau `sortOrder` dikirim.
2. **Jalur Cepat *In-Memory Cache* (`isDefaultPublicActive`)**:
   - Aktif bila `search` kosong, `status` kosong atau `'ACTIVE'`, `sortBy` kosong atau `'sequence'`, dan `sortOrder` kosong atau `'asc'`.
   - Memeriksa `this.cachedActiveBanners` (TTL **60 detik**, `CACHE_TTL_MS = 60_000`).
   - Pada *cache miss*, memuat seluruh banner dengan kondisi `status = 'ACTIVE'` **atau** `(status = 'SCHEDULED' AND startDate <= now AND endDate >= now)` diurutkan `sequence ASC`, lalu menyimpannya ke memori.
   - Jika `!isPaginated`, mengembalikan array mentah `Banner[]`. Jika `isPaginated`, melakukan *slice* di memori (`limit` di-clamp `1..100`, default `20`) dan mengembalikan `{ data, meta }` lewat `createPaginationMeta()`.
3. **Jalur Query Kustom**: Jika ada parameter pencarian, `sortBy` lain (`sequence`, `createdAt`, `startDate`, `endDate`, `title`, `clickCount`), `sortOrder=desc`, atau `status` lain, query langsung menembak PostgreSQL dengan `findMany` + `count` paralel.

### 3.2 Pelacakan Klik CTR (`POST` / `PATCH /api/v1/banners/:id/click`)

- Mendukung metode `PATCH` maupun `POST` pada rute `banners/:id/click`, `promos/:id/click`, dan `api/banners/:id/click` dengan kode status HTTP `204 No Content`.
- Menjalankan increment atomik `prisma.banner.update({ where: { id }, data: { clickCount: { increment: 1 } } })`.
- Error (misalnya `id` tidak ditemukan) ditelan diam-diam oleh blok `try/catch` agar UX redirect pengguna di storefront tidak pernah terganggu.

### 3.3 Admin CRUD, `next-sequence` & *Active Sequence Collision Guard*

1. **Auto-Sequence Helper (`GET /api/v1/admin/banners/next-sequence`)**:
   - Membutuhkan izin `promotion:read`.
   - Mencari `sequence` tertinggi dari banner berstatus `ACTIVE` dan mengembalikan `{ lastActiveSequence, nextSequence: lastActiveSequence + 1 }`.
2. **Listing Admin (`GET /api/v1/admin/banners`)**:
   - Membutuhkan izin `promotion:read`; menerima `page` (default `1`), `limit` (default `10`), `status`, dan `search` (`title` *case-insensitive*), terurut `sequence ASC`.
3. **Create (`POST /api/v1/admin/banners`)**:
   - Membutuhkan izin `promotion:manage`.
   - Jika `sequence` tidak dikirim, otomatis memanggil `getNextSequence()`.
   - **Active Sequence Collision Guard**: Bila `targetStatus === 'ACTIVE'`, memeriksa apakah ada banner `ACTIVE` lain dengan `sequence` sama. Jika bentrok → `400 BAD_REQUEST` dengan detail `{ sequence, conflictingBannerId, conflictingTitle }`.
   - Menyimpan banner dan memanggil `invalidateCache()`.
4. **Update (`PUT` & `PATCH /api/v1/admin/banners/:id`)**:
   - Memastikan banner ada (`404 NOT_FOUND`), menjalankan **Active Sequence Collision Guard** dengan pengecualian `id: { not: id }`, memperbarui baris, lalu menginvalidasi cache.
5. **Delete (`DELETE /api/v1/admin/banners/:id`)**:
   - Memastikan banner ada (`404 NOT_FOUND`), melakukan **hard delete**, lalu menginvalidasi cache.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Siklus Hidup Status (`BannerStatus`)

| Status | Visibilitas Publik | Partisipasi *Collision Guard* | Catatan |
|---|---|---|---|
| `ACTIVE` | Tampil langsung di Hero Carousel | **Ya** — tidak boleh berbagi `sequence` dengan banner `ACTIVE` lain | Menjadi acuan `getNextSequence()` |
| `SCHEDULED` | Tampil hanya saat `startDate <= now <= endDate` | Tidak diperiksa oleh *Collision Guard* saat ini | `startDate` & `endDate` wajib secara bisnis |
| `INACTIVE` | Diarsipkan, tidak tampil di beranda | Tidak diperiksa | Boleh memiliki `sequence` duplikat |

### 4.2 Spesifikasi *Promotion-Ready*: Pengurutan Atomik `▲/▼`

> [!NOTE] Status: Planned / RFC v1.0 (`promo-banner-ordering-2026`)
> Spesifikasi pada sub-bagian ini berstatus **Planned / RFC v1.0** (belum diimplementasikan pada `src/modules/product-catalog/` per 2026-11-24). Saat implementasi telah digabungkan ke codebase, bagian ini dapat langsung dipromosikan ke spesifikasi aktif hanya dengan menghapus kotak status ini.
>
> **1. Endpoint Baru**:
>
> - `PATCH /api/v1/admin/banners/:id/sequence`
> - **Guard**: `JwtAuthGuard`, `PermissionsGuard` dengan kebijakan **Platform-Only** (`promotion:manage` khusus `global_permissions`, menolak tenant vendor).
> - **Request Body (`ReorderBannerSequenceDto`)**:
>   - Mode relatif: `{ "direction": "UP" | "DOWN" }` (tombol `▲` / `▼` di Admin Table).
>   - Mode absolut: `{ "targetSequence": number }` (integer `1..N`, untuk *jump-to-position* atau *drag-and-drop*).
> - **Response (`200 OK`)**: Mengembalikan banner yang diperbarui beserta daftar urutan aktif terbaru (`{ updatedBanner, activeOrder }`) dalam envelope `ResponseInterceptor`.
>
> **2. Serialisasi Konkurensi dengan PostgreSQL Advisory Lock**:
>
> Seluruh operasi yang memutasi urutan (`PATCH /:id/sequence`, `POST /admin/banners`, `PATCH /admin/banners/:id`, dan `DELETE /admin/banners/:id`) dijalankan di dalam `prisma.$transaction(async (tx) => { ... })` dengan mengunci transaksi di baris pertama menggunakan kunci tetap 64-bit:
>
> ```sql
> SELECT pg_advisory_xact_lock(735202601);
> ```
>
> Kunci `pg_advisory_xact_lock(735202601)` otomatis dilepas saat transaksi `COMMIT` atau `ROLLBACK`, menghilangkan *race condition* antar-admin dan potensi *deadlock* pembaruan banyak baris.
>
> **3. Urutan Deterministik 3 Tingkat**:
>
> Seluruh query publik dan admin wajib menggunakan pengurutan deterministik agar posisi banner tidak pernah melompat saat terjadi nilai `sequence` sama (mis. pada data historis atau banner `SCHEDULED`):
>
> ```typescript
> orderBy: [{ sequence: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]
> ```
>
> **4. Auto-Healing `1..N` Saat Hapus / Nonaktifkan**:
>
> Ketika banner `ACTIVE` dihapus (`DELETE`) atau statusnya diubah dari `ACTIVE` → `INACTIVE`/`SCHEDULED`, transaksi yang sama di bawah `pg_advisory_xact_lock(735202601)` langsung merapikan ulang nomor urut seluruh banner `ACTIVE` tersisa menjadi rapat `1..N` tanpa celah (*gapless sequence*), lalu memanggil `invalidateCache()`.
>
> **5. Kode Error Standar Baru (Rencana Penambahan ke `ErrorCode`)**:
>
> | HTTP Status | `error.code` | Kondisi Pemicu |
> |---|---|---|
> | `404` | `BANNER_NOT_FOUND` | Banner dengan `:id` tidak ditemukan |
> | `400` | `BANNER_SEQUENCE_OUT_OF_BOUNDS` | `direction: "UP"` pada posisi `1`, `direction: "DOWN"` pada posisi `N`, atau `targetSequence < 1` / `> N` |
> | `409` | `BANNER_SEQUENCE_CONFLICT` | Konflik urutan pada banner `ACTIVE` (termasuk bila dipaksakan lewat partial unique index DB `WHERE status = 'ACTIVE'`) |
>
> **6. Kontrak Frontend Admin Panel**:
>
> - **Komponen UI**: `<BannerSequenceCell />` menampilkan nomor urut aktif serta tombol interaktif `▲` (disable di posisi 1) dan `▼` (disable di posisi N) hanya untuk baris berstatus `ACTIVE`.
> - **Mutation Hook**: `useReorderBannerSequence` memanggil `PATCH /api/v1/admin/banners/:id/sequence`, menonaktifkan tombol selama *in-flight* (anti *double-click*), dan menginvalidasi query key daftar banner admin (`['admin-banners']`).

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error (Kode Aktual)

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `sequence` bentrok dengan banner `ACTIVE` lain | *Active Sequence Collision Guard* menolak simpan | `400 BAD_REQUEST` | Tidak ada perubahan DB |
| Banner `:id` tidak ditemukan pada `PUT`/`PATCH`/`DELETE` | Service melempar `NotFoundAppException` | `404 NOT_FOUND` | Tidak ada perubahan DB |
| Banner `:id` tidak ditemukan pada `POST`/`PATCH /:id/click` | Error ditelan oleh `try/catch` | `204 No Content` | Tidak ada perubahan DB |
| Field `description` dikirim dalam JSON Create/Update | Prisma menolak field tak dikenal pada `model Banner` | `500 INTERNAL_SERVER_ERROR` | Mutasi gagal |
| Query publik `GET /banners?status=INVALID_ENUM` | Prisma melempar error validasi enum `BannerStatus` | `500 INTERNAL_SERVER_ERROR` | Tidak ada mutasi DB |
| Rate limit klik terlampaui | `ApiRateLimitGuard` menolak dengan `Retry-After` | `429 RATE_LIMIT_EXCEEDED` | Klik tidak terhitung |

### 5.2 Concurrency & Race Conditions

- **Collision Guard Race Condition**: Pemeriksaan `findFirst({ status: 'ACTIVE', sequence })` dan `create()`/`update()` tidak dibungkus transaksi, tidak memakai *advisory lock*, dan tabel `banners` belum memiliki *partial unique index* (`CREATE UNIQUE INDEX ... ON banners(sequence) WHERE status = 'ACTIVE'`). Dua admin yang menekan tombol simpan bersamaan untuk `sequence: 1` dapat sama-sama lolos dan menciptakan dua banner aktif dengan urutan identik.
- **Multi-Instance Cache Skew**: `cachedActiveBanners` berada di RAM proses masing-masing pod; invalidasi pada satu pod tidak langsung mengosongkan cache pod lain hingga TTL 60 detik berakhir.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!WARNING] Implementation Note — Temuan Keamanan P0 & Bug P1/P2 pada Banner Engine
> Audit kode pada `BannersController`, `BannersService`, `CreateBannerDto`, `PermissionsGuard`, `seed-user.ts`, dan `ApiRateLimitGuard` menemukan 5 isu prioritas tinggi yang aktif saat ini:
>
> 1. **[P0 Security — Vendor Banner Takeover]** `BannersController` mendeklarasikan `@RequirePermissions({ action: 'promotion:manage' })` (dan `promotion:read`) **tanpa** pembatasan *platform-only*. Pada `scripts/seed/seed-user.ts` (baris 1956 & 1994), peran tenant `Vendor Owner` memiliki izin `promotion:manage` di dalam `tenant_permissions[shopId]`. Di sisi lain, `PermissionsGuard` (`src/core/guards/permissions.guard.ts` baris 108–110) memiliki *fallback* `Object.values(tenantPermissions).some(...)` saat `isTenantSpecific` tidak diset! Akibatnya, **setiap Vendor Owner yang terautentikasi dapat mengakses seluruh endpoint `/api/v1/admin/banners*` — membuat, mengedit, mengunggah gambar, atau menghapus Hero Banner global milik platform!**
> 2. **[P1 Security & Crash — Public Banner Leak via `status` Query]** Pada `BannersService.getActiveBanners()` baris 113–114, endpoint publik `GET /api/v1/banners` meneruskan `query.status` langsung ke `where.status = query.status` jika `query.status !== 'all'` (dan mengosongkan filter status bila `status=all`). Akibatnya:
>    - Siapa pun di internet dapat memanggil `GET /api/v1/banners?status=INACTIVE` atau `?status=SCHEDULED` atau `?status=all` untuk membaca seluruh banner arsip/rahasia kampanye masa depan.
>    - Mengirim nilai selain enum `BannerStatus` (mis. `?status=FOO`) menyebabkan Prisma crash dengan HTTP `500 INTERNAL_SERVER_ERROR`.
> 3. **[P1 Bug — `CreateBannerDto.description` Prisma 500 Crash]** `CreateBannerDto` (`banner.dto.ts` baris 14–16) mendefinisikan `description?: string`, tetapi `model Banner` di `schema.prisma` **tidak memiliki kolom `description`**. Karena `BannersService.create()` dan `update()` meneruskan DTO langsung ke `data: createBannerDto`, setiap payload yang menyertakan `description` langsung crash dengan HTTP `500 INTERNAL_SERVER_ERROR` (*Unknown argument `description`*).
> 4. **[P1 Concurrency & Validation Gap]** Tidak ada *partial unique index* atau transaksi untuk *Active Sequence Collision Guard*, tidak ada validasi wajib `startDate` & `endDate` (maupun `startDate < endDate`) ketika `status === 'SCHEDULED'`, dan `BannersController.findAll()` tidak membatasi (*clamp*) nilai `page`/`limit` atau melindungi terhadap `NaN`.
> 5. **[P2 Rate-Limit Asymmetry]** Pada `ApiRateLimitGuard.classifyApiRateLimitTier()` (`src/core/security/api-rate-limit.guard.ts` baris 88–103), rute alias `POST`/`PATCH /api/v1/promos/:id/click` cocok dengan `path.includes('/promos')` sehingga terkena tier `transactional_write` (**30 req/60s**), sedangkan rute kanonik `POST`/`PATCH /api/v1/banners/:id/click` masuk ke tier `mutation` (**90 req/60s**).

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Observability & Domain Events

- **Domain Events & Audit**: `BannersService` saat ini **tidak** memancarkan *domain event* ke `EventEmitter2` dan **tidak** mencatat audit log admin saat banner dibuat, diubah, atau dihapus.
- **Metrik CTR**: Disimpan langsung pada kolom `banners.clickCount` dan dapat diurutkan melalui query `sortBy=clickCount&sortOrder=desc`.
- **Sinyal Monitoring yang Disarankan**:
  - Audit akses pada `/api/v1/admin/banners*` oleh akun dengan `primaryRole` non-platform (`VENDOR_OWNER`) sampai celah P0 *Vendor Banner Takeover* ditutup.
  - Tingkat error `500` pada `GET /api/v1/banners` (upaya *fuzzing* query `?status=`) dan `POST`/`PATCH /api/v1/admin/banners` (field `description`).

### 7.2 Referensi Silang

- Kontrak API Banner & Promo: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- Strategi Cache `cachedActiveBanners`: [caching-and-redis-keys.md](../10-data-model/caching-and-redis-keys.md)
- Alur Unggah Media Banner Desktop/Mobile: [product-and-banner-media.md](./product-and-banner-media.md)
- Integrasi UI Admin Banner & Kategori: [b2b-admin-banner-and-category-ui.md](../60-frontend-integration/b2b-admin-banner-and-category-ui.md)
- ADR Pengurutan Banner & Advisory Lock: [ADR-0007-planned-banner-sequence-ordering-advisory-lock.md](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
- Sejarah RFC & Audit Keamanan Banner: [2026-promo-banner-ordering-rfc-and-security-audit.md](../99-history/2026-promo-banner-ordering-rfc-and-security-audit.md)
