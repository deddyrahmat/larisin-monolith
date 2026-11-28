---
title: Alur Customer Wishlist & Batch Hydration
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/wishlist/service/wishlist.service.ts
  - src/modules/wishlist/controller/wishlist.controller.ts
  - src/modules/wishlist/repository/wishlist.repository.ts
  - src/modules/wishlist/presenter/wishlist.presenter.ts
  - src/modules/wishlist/dto/wishlist.dto.ts
---

# Alur Customer Wishlist & Batch Hydration

Dokumen ini menjelaskan alur bisnis **Customer Wishlist** pada Larisin: prinsip *Database-per-Module* tanpa foreign key lintas database, strategi **Batch Hydration** anti-N+1 melalui `PRODUCT_CONTRACT.getPublicProductsBatch()`, semantik REST **idempoten** (`PUT` dan `DELETE`) untuk *optimistic UI*, batas kuota **500 produk per akun** (`WISHLIST_LIMIT_REACHED`), serta penanganan produk yang dihapus atau dinonaktifkan penjual.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pelanggan menyimpan produk favorit untuk dibeli nanti dengan respons instan (*optimistic UI* tombol Love), tanpa membebani database katalog dan tanpa membuat halaman Wishlist rusak ketika salah satu produk dihapus atau habis stok/dinonaktifkan oleh penjual.
- **Aktor Terlibat**:
  - **Customer Terautentikasi (`JwtAuthGuard`)**: Hanya dapat melihat, menambah, dan menghapus wishlist miliknya sendiri (`req.user.id || req.user.sub`).
  - **Sistem (`WishlistController`, `WishlistService`, `WishlistRepository`, `WishlistPresenter`)**: Mengelola relasi `(userId, productId)` pada database `larisin_users` (tabel `wishlist_items`).
  - **Product Catalog Module (`PRODUCT_CONTRACT`)**: Menyediakan validasi produk saat `PUT` (`getProductById`) dan hidrasi massal saat `GET` (`getPublicProductsBatch`) secara *in-process* (tanpa HTTP/gRPC overhead).
- **Prakondisi**:
  - Pengguna wajib login (`JwtAuthGuard` pada seluruh 4 endpoint `/api/v1/wishlist*`).
  - Kuota maksimal per pengguna: `WISHLIST_MAX_ITEMS = 500` produk.
  - Paginasi pada `GET /api/v1/wishlist`: default `page = 1`, `limit = 20` (maksimal `100`, divalidasi oleh `ListWishlistQueryDto`).

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Membaca Daftar Wishlist Terhidrasi (`GET /api/v1/wishlist` & `GET /api/v1/wishlist/ids`)

```mermaid
sequenceDiagram
    autonumber
    actor User as Customer (Storefront)
    participant Ctrl as WishlistController (JwtAuthGuard)
    participant Svc as WishlistService
    participant Repo as WishlistRepository (larisin_users)
    participant Prod as PRODUCT_CONTRACT (ProductCatalog)
    participant Pres as WishlistPresenter

    opt Sinkronisasi Cepat Ikon Love (ProductCard / PDP)
        User->>Ctrl: GET /api/v1/wishlist/ids
        Ctrl->>Svc: listProductIds(userId)
        Svc->>Repo: findProductIdsByUser(userId) (orderBy createdAt DESC)
        Ctrl-->>User: 200 OK { data: ["prd_1", "prd_2"], meta: { total: 2 } }
    end

    User->>Ctrl: GET /api/v1/wishlist?page=1&limit=20
    Ctrl->>Svc: list(userId, { page, limit })
    par Ambil Halaman Item & Total Count
        Svc->>Repo: findPageByUser(userId, skip, take)
    and
        Svc->>Repo: countByUser(userId)
    end
    Svc->>Prod: getPublicProductsBatch(records.map(r => r.productId))
    Note right of Prod: 1 batch call in-memory (0 N+1, 0 cross-DB join)
    Prod-->>Svc: Map<productId, ProductPublicDetail>
    Svc->>Pres: toWishlistItemView(record, productMap.get(record.productId))
    Note right of Pres: Produk hilang/nonaktif -> isAvailable: false, product: null
    Ctrl-->>User: 200 OK { data: WishlistItemView[], meta: PaginationMeta }
```

### 2.2 Menambah (`PUT`) dan Menghapus (`DELETE`) Item Wishlist secara Idempoten

```mermaid
sequenceDiagram
    autonumber
    actor User as Customer (Optimistic UI)
    participant Ctrl as WishlistController (JwtAuthGuard)
    participant Svc as WishlistService
    participant Repo as WishlistRepository (larisin_users)
    participant Prod as PRODUCT_CONTRACT (ProductCatalog)

    User->>Ctrl: PUT /api/v1/wishlist/:productId
    Ctrl->>Svc: add(userId, productId)
    Svc->>Repo: findOne(userId, productId)
    alt Sudah Ada di Wishlist (Idempoten)
        Ctrl-->>User: 200 OK { productId, isWishlisted: true, wishlistedAt }
    else Belum Ada
        Svc->>Prod: getProductById(productId)
        alt Produk Tidak Ada atau !isProductPurchasable(product)
            Svc-->>User: 404 PRODUCT_NOT_FOUND
        else Produk Tersedia
            Svc->>Repo: countByUser(userId)
            alt total >= 500 (WISHLIST_MAX_ITEMS)
                Svc-->>User: 409 WISHLIST_LIMIT_REACHED { limit: 500 }
            else Masih Di Bawah Kuota
                Svc->>Repo: upsert(userId, productId) (Unique userId_productId)
                Ctrl-->>User: 200 OK { productId, isWishlisted: true, wishlistedAt }
            end
        end
    end

    User->>Ctrl: DELETE /api/v1/wishlist/:productId
    Ctrl->>Svc: remove(userId, productId)
    Svc->>Repo: deleteMany({ where: { userId, productId } })
    Ctrl-->>User: 200 OK { productId, isWishlisted: false, wishlistedAt: null }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Mengapa `PUT` & `DELETE` Idempoten (Bukan Endpoint "Toggle")?

Desain API Wishlist sengaja memilih `PUT /api/v1/wishlist/:productId` (tetapkan status menjadi *wishlisted*) dan `DELETE /api/v1/wishlist/:productId` (tetapkan status menjadi *tidak wishlisted*) alih-alih `POST /wishlist/toggle`:

- Jika pengguna melakukan *double-click* tombol Love atau interceptor autentikasi mengulang (*retry*) request setelah refresh token otomatis, `PUT` berulang **selalu** menghasilkan status akhir `isWishlisted: true` dan `DELETE` berulang **selalu** menghasilkan `isWishlisted: false`.
- Frontend *optimistic UI* tidak pernah mengalami *desync* (berkebalikan dengan state server).

### 3.2 Aturan Penambahan Item (`PUT /api/v1/wishlist/:productId`)

1. **Short-Circuit Idempotency**: Jika `(userId, productId)` sudah ada di `wishlist_items`, service langsung mengembalikan `200 OK` (`"Produk sudah ada di Wishlist"`) **tanpa** memanggil `PRODUCT_CONTRACT` dan **tanpa** terkena penolakan kuota 500.
2. **Validasi Kelayakan Produk**: Memanggil `productContract.getProductById(productId)` lalu memeriksa `isProductPurchasable(product)`. Jika produk tidak ada, berstatus draft/arsip, atau dinonaktifkan → melempar **`404 Not Found`** (`PRODUCT_NOT_FOUND`).
3. **Batas Kuota 500 Item**: Memeriksa `countByUser(userId) >= 500` (`WISHLIST_MAX_ITEMS`). Jika penuh → melempar **`409 Conflict`** (`WISHLIST_LIMIT_REACHED`, `details: { limit: 500 }`).
4. **Penyimpanan Aman Konkurensi**: Menyimpan via `repository.upsert()` menggunakan *composite unique key* `userId_productId`, lalu mengembalikan `WishlistStateView`:

   ```json
   {
     "productId": "prd_01JABC",
     "isWishlisted": true,
     "wishlistedAt": "2026-11-23T16:40:00.000Z"
   }
   ```

### 3.3 Penanganan Produk yang Dihapus / Dinonaktifkan pada `GET /api/v1/wishlist`

Karena `wishlist_items.productId` tidak memiliki foreign key ke database katalog, produk yang sebelumnya sudah disimpan pengguna bisa saja suatu hari dihapus atau dinonaktifkan oleh penjual. Alih-alih menghilangkannya secara misterius atau melempar error 500, `toWishlistItemView()` (`src/modules/wishlist/presenter/wishlist.presenter.ts`) membentuk respons yang tetap terstruktur:

```json
{
  "id": "wsh_uuid_123",
  "productId": "prd_deleted_999",
  "wishlistedAt": "2026-10-15T08:12:00.000Z",
  "isAvailable": false,
  "product": null
}
```

- `isAvailable`: dihitung dari `isProductPurchasable(product)`. Bernilai `false` jika produk dihapus (`product: null`) **atau** jika data produk masih ada tetapi statusnya nonaktif/tidak dapat dibeli.
- `product`: objek detail produk publik dari katalog, atau `null` jika tidak ditemukan di `productMap`.
- UI menampilkan kartu dengan lencana *"Produk tidak tersedia"* sekaligus tombol hapus (`DELETE /api/v1/wishlist/:productId`) agar pelanggan dapat membersihkan daftar keinginannya sendiri.

### 3.4 Penghapusan Item (`DELETE /api/v1/wishlist/:productId`)

- Menjalankan `prisma.wishlistItem.deleteMany({ where: { userId, productId } })` yang bersifat idempoten (tidak melempar `P2025` / 404 meski item sudah terhapus sebelumnya).
- Mengembalikan `200 OK` dengan `{ productId, isWishlisted: false, wishlistedAt: null }`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `PUT` produk yang sudah ada di wishlist | Short-circuit mengembalikan state eksisting | `200 OK` (`isWishlisted: true`) | Tidak menambah baris baru; tidak kena error kuota |
| `PUT` produk yang tidak ada / arsip / tidak purchasable | Ditolak oleh `isProductPurchasable(product)` | `404 PRODUCT_NOT_FOUND` | Item tidak disimpan |
| `PUT` produk baru saat wishlist sudah berisi 500 item | Ditolak sebelum `upsert` | `409 WISHLIST_LIMIT_REACHED` | `details: { limit: 500 }`; pengguna perlu hapus item lama |
| `DELETE` produk yang memang tidak ada di wishlist | `deleteMany` mengembalikan count `0`, tetap sukses | `200 OK` (`isWishlisted: false`) | State akhir konsisten |
| Produk di wishlist kemudian dihapus/dinonaktifkan penjual | `GET /wishlist` tetap mengembalikan item dengan `isAvailable: false` dan `product: null` (jika terhapus) | `200 OK` | UI merender badge "Tidak tersedia" + tombol hapus |
| Wishlist user masih kosong saat `GET /wishlist` | `records = []`; `getPublicProductsBatch([])` dipanggil dengan array kosong | `200 OK` (`data: []`, `meta.total: 0`) | Tidak error |
| Query `limit > 100` atau `page < 1` pada `GET /wishlist` | Ditolak oleh `ListWishlistQueryDto` via `ValidationPipe` | `400 VALIDATION_ERROR` | Melindungi query batch hydration dari payload raksasa |
| Pengguna belum login memanggil endpoint wishlist mana pun | Ditolak oleh `JwtAuthGuard` | `401 UNAUTHORIZED` | Wishlist bersifat *AUTH ONLY* |

---

## 5. Concurrency & Race Conditions

1. **Double-Click `PUT /api/v1/wishlist/:productId` secara Paralel**:
   - Kedua request dapat lolos `findOne()` bersamaan sebelum baris pertama tersimpan.
   - **Mitigasi**: `WishlistRepository.upsert()` menargetkan composite unique key `userId_productId`, sehingga operasi di PostgreSQL tetap aman dan idempoten tanpa duplikasi.
2. **Penambahan Paralel Tepat di Ambang Batas 500 Item**:
   - Karena `countByUser(userId)` dan `upsert()` tidak dibungkus *serializable transaction*, dua request paralel untuk dua produk berbeda ketika jumlah saat ini `499` secara teoritis dapat menghasilkan `501` item. Dampak bisnisnya sangat minimal karena batas `500` adalah *soft guardrail* anti-abuse, bukan saldo finansial.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Operasi wishlist tidak dicatat ke `SecurityAuditService`.
- **Domain Events**: Modul Wishlist tidak memancarkan event `EventEmitter2` (konsumsi data produk bersifat *synchronous in-process contract* via `PRODUCT_CONTRACT`).
- **Sinyal Monitoring Produksi**:
  - Latensi `PRODUCT_CONTRACT.getPublicProductsBatch()` pada `GET /api/v1/wishlist` (pastikan selalu 1 batch query, bukan N+1).
  - Frekuensi `409 WISHLIST_LIMIT_REACHED` untuk mengevaluasi apakah batas 500 produk per pengguna sudah memadai.

---

## 7. Referensi Silang

- Kontrak API Wishlist: [API Reference — Wishlist](../30-api-reference/wishlist.md)
- Skema Tabel `wishlist_items`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Keputusan In-Process Contract (Pengganti gRPC): [ADR-0003 In-Process Contract Replaces gRPC](../90-decisions/ADR-0003-in-process-contract-replaces-grpc.md)
- Integrasi Optimistic UI Frontend: [Optimistic Auth & Cart Sync](../60-frontend-integration/optimistic-auth-and-cart-sync.md)
