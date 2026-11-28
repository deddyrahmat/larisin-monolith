---
title: "Integrasi B2B: Panel Ulasan Vendor & Moderasi Admin"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - scripts/seed/seed-user.ts
---

# Integrasi B2B: Panel Ulasan Vendor & Moderasi Admin

Panduan ini mendokumentasikan standar integrasi komponen bersama `@larisin-b2b/shared-ui` (`ProductReviewsSection.tsx`) yang dipakai oleh **Seller Center (`remote-vendor`)** dan **Admin Portal (`remote-admin`)**, termasuk pola preservasi envelope `b2bApi`, spesifikasi animasi histogram, pemutar video `VideoThumbnail`, kontrak balasan penjual & moderasi admin, serta **daftar P0 Backend Blockers** yang wajib diketahui tim Frontend & Backend.

---

> [!WARNING] Implementation Note
> **P0 BACKEND BLOCKERS YANG TERVERIFIKASI DI CODEBASE (Per 2026-11-24):**
>
> Sebelum mengaktifkan tombol aksi **Moderasi Admin** dan **Balasan Penjual / Hapus Komentar** di produksi B2B, perhatikan 3 cacat kritis backend berikut (rincian forensik tersedia di [Audit Keamanan & RBAC Review Module](../99-history/2026-review-security-and-rbac-gap-audit.md)):
>
> 1. **Lockout `SUPER_ADMIN` pada `/api/v1/admin/reviews`**: `AdminReviewController` (`src/modules/review/controller/admin.review.controller.ts` baris 33 & 69) memeriksa `if (req.user.primaryRole !== 'ADMIN')`. Padahal seluruh akun admin platform hasil seeding (`scripts/seed/seed-user.ts`, seperti `admin@larisin.com`, `ops.lead@larisin.com`, `cs.supervisor@larisin.com`) memiliki `primaryRole: 'SUPER_ADMIN'`. Akibatnya, `SUPER_ADMIN` langsung terkena **`403 Forbidden`** saat membuka daftar moderasi atau mengubah status ulasan!
> 2. **Mismatch Role `VENDOR` & `req.user.role` Undefined pada Komentar**:
>    - Di `CommentController.addComment()` (`src/modules/review/controller/comment.controller.ts` baris 28), backend mengecek `req.user.primaryRole === 'VENDOR' ? 'SELLER' : ...`. Padahal `AuthClaimsService` (`src/modules/auth/session/auth-claims.service.ts`) menerbitkan `VENDOR_OWNER` dan `VENDOR_STAFF` (bukan `'VENDOR'`). Akibatnya, balasan dari penjual tersimpan dengan `role: 'BUYER'`, sehingga badge **"Balasan Penjual"** tidak terdeteksi! Hal sama berlaku bagi `SUPER_ADMIN` yang ikut jatuh menjadi `'BUYER'`. Selain itu, backend belum memverifikasi kepemilikan toko (`review.shopId`).
>    - Di `CommentController.deleteComment()` (baris 46), backend membaca `const role = req.user.role;` yang selalu **`undefined`** karena `JwtAuthGuard` menyuntikkan `primaryRole` (bukan `role`). Akibatnya, Admin/Super Admin **gagal menghapus** komentar milik pengguna lain (tertolak HTTP `400 Bad Request` dengan `ErrorCode.FORBIDDEN`).
> 3. **Perubahan Status Admin Melewati Rekalkulasi Rating**: `AdminReviewController.updateStatus()` (`PUT /api/v1/admin/reviews/:id/status?status=...`) langsung memanggil `this.prisma.review.update(...)` **tanpa** memanggil `ReviewService.recalculateProductAggregate()` dan **tanpa** memancarkan event `review.rating.updated`. Ulasan yang di-`HIDDEN` atau `DELETED` oleh admin masih tetap dihitung di `ProductRatingAggregate` dan `Product.rating` sampai ada pembeli lain yang membuat/mengedit ulasan pada produk yang sama!

---

## 1. Arsitektur Komponen Bersama `@larisin-b2b/shared-ui`

Pada portal B2B (`b2b-workspace`), baik `remote-vendor` maupun `remote-admin` membuka panel ulasan melalui **Drawer Detail & Ulasan Produk** yang merender komponen terstandarisasi `ProductReviewsSection.tsx`.

```mermaid
flowchart LR
    V["remote-vendor (Seller Center Drawer)"] --> S["@larisin-b2b/shared-ui: ProductReviewsSection.tsx"]
    A["remote-admin (Admin Portal Drawer)"] --> S
    S --> API["b2bApi (Axios + Envelope Preserving)"]
    API --> R1["GET /api/v1/reviews?productId=..."]
    API --> R2["POST /api/v1/reviews/:id/comments"]
    API --> R3["GET & PUT /api/v1/admin/reviews"]
```

---

## 2. Envelope-Preserving Pattern pada `b2bApi`

Saat `b2bApi` memanggil `GET /api/v1/reviews?productId={id}`, respons dari `ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts`) berbentuk:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [ /* array review */ ],
  "error": null,
  "meta": {
    "total": 3,
    "page": 1,
    "limit": 10,
    "totalPages": 1,
    "aggregate": {
      "averageRating": 4.33,
      "bayesianRating": 4.23,
      "totalReviews": 3,
      "distribution": {
        "star5": { "count": 1, "percentage": 33 },
        "star4": { "count": 2, "percentage": 67 },
        "star3": { "count": 0, "percentage": 0 },
        "star2": { "count": 0, "percentage": 0 },
        "star1": { "count": 0, "percentage": 0 }
      }
    }
  }
}
```

### 2.1 Larangan Unwrap Prematur

```typescript
// SALAH BESAR: res.data adalah array (truthy) sehingga res.meta.aggregate terbuang!
// const payload = res?.data ?? res;

// BENAR: Kirimkan seluruh envelope ke normalizer
const normalized = normalizeReviewsPayload(res);
```

### 2.2 Kontrak `normalizeReviewsPayload(res)` dengan Resilient Fallback

Normalizer di `@larisin-b2b/shared-ui` wajib:

1. Mengekstrak array ulasan dari `res?.data` (atau `res?.reviews` jika ada adapter lama).
2. Membaca agregat secara berurutan dari **`res?.meta?.aggregate ?? res?.aggregate`**.
3. Memiliki **resilient fallback**: apabila objek `aggregate` belum tersedia (misalnya produk belum memiliki baris `ProductRatingAggregate`), hitung `averageRating` dan `distribution` (`star5..star1` beserta `count` dan `percentage`) secara dinamis dari array ulasan yang diterima agar histogram tidak pernah kosong atau `NaN`.
4. Melakukan deduplikasi komentar tingkat atas dengan `.filter((c) => !c.parentId)` (mitigasi duplikasi reply dari `ReviewService.getProductReviews`).

---

## 3. Spesifikasi Visual UI B2B

### 3.1 Cascading Animated Progress Bar

Bar distribusi rating bintang 5 hingga bintang 1 pada `ProductReviewsSection.tsx` menggunakan animasi *cascading wave* agar visualisasi statistik terasa halus saat Drawer dibuka:

| Properti | Spesifikasi Wajib |
| --- | --- |
| **CSS Transition** | `transition: width 0.85s cubic-bezier(0.16, 1, 0.3, 1) ${delay}ms` |
| **Staggered Delay** | Bintang 5: `0ms`, Bintang 4: `70ms`, Bintang 3: `140ms`, Bintang 2: `210ms`, Bintang 1: `280ms` |
| **Gradien Warna** | `linear-gradient(90deg, #ff5200 0%, #f59e0b 100%)` |
| **Lifecycle Drawer** | Wajib mengaktifkan `destroyOnClose` pada Ant Design `Drawer` di `remote-vendor` dan `remote-admin` agar animasi progress bar dieksekusi segar setiap kali drawer produk dibuka |

### 3.2 Komponen `VideoThumbnail` & Modal HTML5 Player

Untuk media bertipe `VIDEO` pada ulasan produk:

1. **Auto-Frame Fallback (`#t=0.5`)**: Jika `media.thumbnailUrl` (atau `media.thumbnail`) bernilai `null`, render elemen `<video src="{resolvedUrl}#t=0.5" preload="metadata" muted playsInline />` agar browser mengekstrak frame pada detik `0.5` secara otomatis tanpa request AJAX/blob ke MinIO.
2. **Duration Pill Badge**: Ekstrak durasi video secara otomatis via event `onLoadedMetadata` (`e.currentTarget.duration`) apabila `media.duration` dari backend bernilai `null`, lalu tampilkan pill monospaced (`mm:ss`, contoh `00:15`) di pojok kanan bawah thumbnail.
3. **Interactive Modal Player**: Mengklik thumbnail membuka modal HTML5 `<video controls autoPlay playsInline />` langsung di atas Drawer tanpa meninggalkan halaman produk.
4. **Kepatuhan Media Rendering**: Seluruh aturan media di [B2C Product Reviews & Media UX §5](./b2c-product-reviews-and-media-ux.md) berlaku penuh di B2B (native `<img />` / `<video />`, dilarang `b2bApi.get(url, { responseType: 'blob' })`, wajib `node.complete` guard, wajib `resolveImageUrl()`, dan fallback Inline SVG).

---

## 4. Kontrak Integrasi Seller Reply & Admin Moderation

### 4.1 Seller Reply (`remote-vendor`)

| Aksi | Endpoint | Payload / Query | Catatan Integrasi |
| --- | --- | --- | --- |
| Tambah balasan komentar | `POST /api/v1/reviews/:reviewId/comments` | JSON `{ content: string, parentId?: string }` | `parentId` hanya boleh menunjuk komentar root (`parentId === null`); nested maksimal 1 level |
| Hapus komentar sendiri | `DELETE /api/v1/reviews/:reviewId/comments/:commentId` | — | Berhasil bila `comment.userId === currentUser.id`; soft-delete (`isDeleted = true`) |

**Mitigasi sementara di UI Seller Center** (sampai P0 Blocker #2 diperbaiki di backend):

- Tandai apakah balasan berasal dari penjual dengan memeriksa `comment.role === 'SELLER'` **atau** fallback mencocokkan `comment.userId === shopOwnerUserId` di sisi UI bila diperlukan sementara.
- Batasi tombol "Balas Ulasan" agar penjual tidak mengirim balasan duplikat berulang kali pada ulasan yang sama.

### 4.2 Admin Moderation (`remote-admin`)

| Aksi | Endpoint | Parameter | Catatan Integrasi |
| --- | --- | --- | --- |
| Daftar semua ulasan | `GET /api/v1/admin/reviews` | Query: `page` (default 1), `limit` (default 10), `status?` (`PUBLISHED` \| `HIDDEN` \| `DELETED`) | Mengembalikan `{ data: Review[], meta: { total, page, limit, totalPages } }` |
| Ubah status moderasi | `PUT /api/v1/admin/reviews/:id/status` | **Query param** `?status=PUBLISHED\|HIDDEN\|DELETED` (bukan JSON body!) | Perhatikan: saat ini `AdminReviewController` membaca `@Query('status')`, bukan `@Body()` |

> [!IMPORTANT]
> Saat P0 Blocker #1 & #3 diperbaiki oleh tim backend, pastikan tim Frontend Admin juga menyelaraskan apakah `PUT /api/v1/admin/reviews/:id/status` tetap menerima query parameter atau dipindahkan ke JSON body, serta memperbarui penanganan HTTP `403` (`INSUFFICIENT_PERMISSION`) jika `PermissionsGuard` mulai diterapkan.

---

## 5. Referensi Lanjutan

- Spesifikasi API komentar & moderasi admin: [Comments & Admin Moderation API](../30-api-reference/comments-and-admin-moderation.md)
- Katalog RBAC & hak akses: [Permission Catalog](../40-security/permission-catalog.md) dan [Security Controls](../40-security/security-controls.md)
- Forensik celah RBAC B2B: [2026 Review Security & RBAC Gap Audit](../99-history/2026-review-security-and-rbac-gap-audit.md)
- Integrasi B2C: [B2C Product Reviews & Media UX](./b2c-product-reviews-and-media-ux.md)
