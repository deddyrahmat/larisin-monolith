---
title: Komentar 1-Level, Vote Helpful & Moderasi Admin
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/prisma/review/schema.prisma
---

# Komentar 1-Level, Vote Helpful & Moderasi Admin

Dokumen ini menjelaskan tiga alur interaksi sosial dan tata kelola pada `ReviewModule`: (1) utas komentar bersarang maksimal 1 level (*1-level nested comment threads*) dengan *soft-delete*, (2) mekanisme toggle vote *helpful-only* (`POST /api/v1/reviews/:id/vote`), serta (3) moderasi ulasan oleh Admin Platform (`GET /api/v1/admin/reviews` dan `PUT /api/v1/admin/reviews/:id/status`), disertai dokumentasi jujur atas sejumlah celah keamanan dan RBAC berprioritas **P0** yang ditemukan pada kode produksi saat ini.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**:
  - **Diskusi Ulasan Terstruktur**: Memungkinkan penjual menanggapi umpan balik pembeli secara publik dan pembeli membalas komentar dengan kedalaman dibatasi 1 level agar tampilan tetap rapi di layar ponsel.
  - **Sinyal Kualitas Ulasan (*Helpful-Only*)**: Memungkinkan pengunjung terautentikasi menandai ulasan yang bermanfaat agar ulasan paling informatif naik saat diurutkan dengan `sortBy=helpful`, tanpa tombol *dislike/downvote* yang rawan disalahgunakan (*brigading*).
  - **Moderasi Konten**: Memberikan kontrol kepada tim Admin Platform untuk menyembunyikan (`HIDDEN`) atau menghapus secara logis (`DELETED`) ulasan yang melanggar kebijakan (SARA, spam, doxxing, atau kata kasar) serta memulihkannya (`PUBLISHED`).
- **Aktor Terlibat**:
  - **Customer (Pembeli Terautentikasi)**: Menambah komentar/balasan, menghapus komentarnya sendiri, dan melakukan toggle vote *helpful*.
  - **Vendor (`VENDOR_OWNER` / `VENDOR_STAFF`)**: Dimaksudkan untuk membalas ulasan pada produk tokonya dengan lencana `SELLER` (lihat catatan bug P0 di Bagian 3).
  - **Platform Admin (`ADMIN` / `SUPER_ADMIN`)**: Memantau daftar ulasan lintas status, mengubah status moderasi ulasan, serta menghapus komentar melanggar (lihat catatan bug P0 di Bagian 3).
- **Prakondisi**:
  - Seluruh endpoint pada `CommentController`, `AdminReviewController`, serta `POST /api/v1/reviews/:id/vote` dan `GET /api/v1/reviews/:id` diproteksi oleh `JwtAuthGuard`.
  - `JwtAuthGuard` menyuntikkan `req.user = { ...payload, id: payload.sub, userId: payload.sub }`, di mana `payload` berasal dari `AuthClaimsService` (`{ sub, email, primaryRole, global_permissions, tenant_permissions }`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna (Buyer / Vendor / Admin)
    participant CommCtrl as CommentController (JwtAuthGuard)
    participant CommSvc as CommentService
    participant RevCtrl as ReviewController (JwtAuthGuard)
    participant RevSvc as ReviewService
    participant AdmCtrl as AdminReviewController (JwtAuthGuard)
    participant DB as ReviewPrismaService (PostgreSQL)

    Note over User,DB: Fase 1 — Tambah & Soft-Delete Komentar (1-Level Thread)
    User->>CommCtrl: POST /api/v1/reviews/:reviewId/comments { content, parentId? }
    CommCtrl->>CommSvc: addComment(userId, mappedRole, reviewId, content, parentId)
    CommSvc->>DB: review.findUnique({ where: { id: reviewId } })
    opt parentId dikirim
        CommSvc->>DB: reviewComment.findUnique({ where: { id: parentId } })
        CommSvc->>CommSvc: Tolak jika parent tidak ditemukan, beda reviewId, atau parent.parentId != null
    end
    CommSvc->>DB: reviewComment.create({ userId, role, reviewId, content, parentId })
    CommCtrl-->>User: 201 Created (ReviewComment)

    User->>CommCtrl: DELETE /api/v1/reviews/:reviewId/comments/:commentId
    CommCtrl->>CommSvc: deleteComment(commentId, userId, req.user.role [undefined!])
    CommSvc->>DB: reviewComment.findUnique({ where: { id: commentId } })
    CommSvc->>DB: reviewComment.update({ where: { id: commentId }, data: { isDeleted: true } })
    CommCtrl-->>User: 200 OK ("Komentar berhasil dihapus")

    Note over User,DB: Fase 2 — Toggle Vote Helpful-Only
    User->>RevCtrl: POST /api/v1/reviews/:id/vote
    RevCtrl->>RevSvc: toggleHelpfulVote(reviewId, userId)
    RevSvc->>DB: reviewVote.findUnique({ where: { reviewId_userId } })
    alt Sudah pernah vote
        RevSvc->>DB: $transaction: reviewVote.delete + review.update(helpfulVotes - 1)
        RevCtrl-->>User: 201 Created { helpful: false }
    else Belum pernah vote
        RevSvc->>DB: $transaction: reviewVote.create + review.update(helpfulVotes + 1)
        RevCtrl-->>User: 201 Created { helpful: true }
    end

    Note over User,DB: Fase 3 — Moderasi Admin Platform
    User->>AdmCtrl: PUT /api/v1/admin/reviews/:id/status?status=HIDDEN
    AdmCtrl->>AdmCtrl: Cek req.user.primaryRole !== "ADMIN" (SUPER_ADMIN ditolak!)
    AdmCtrl->>DB: review.update({ where: { id }, data: { status } })
    AdmCtrl-->>User: 200 OK (Review terupdate — tanpa rekalkulasi rating!)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Komentar 1-Level & Soft-Delete (`CommentController` & `CommentService`)

1. **Tambah Komentar (`POST /api/v1/reviews/:reviewId/comments`)**:
   - Memverifikasi `Review` target ada di database (`404 REVIEW_NOT_FOUND`).
   - Jika `parentId` disertakan:
     - Memeriksa komentar induk ada dan memiliki `parentComment.reviewId === reviewId` (`400 BAD_REQUEST`: *"Invalid parent comment"*).
     - Menegakkan batas kedalaman **maksimal 1 level**: jika `parentComment.parentId` sudah terisi (bukan `null`), lempar `400 BAD_REQUEST` (*"Nested replies are limited to 1 level deep (Reply to top level only)"*).
   - Membuat baris baru pada tabel `review_comments` dengan `role` hasil pemetaan controller (`BUYER`, `SELLER`, atau `ADMIN`).
2. **Hapus Komentar (`DELETE /api/v1/reviews/:reviewId/comments/:commentId`)**:
   - Memeriksa keberadaan komentar (`404 COMMENT_NOT_FOUND`).
   - Memeriksa otorisasi: hanya pembuat komentar (`comment.userId === userId`) atau `role === 'ADMIN'` yang diizinkan menghapus.
   - Melakukan **soft-delete** (`isDeleted: true`) agar struktur integritas relasi utas tetap terjaga dan tidak memutus audit moderasi.

### 3.2 Helpful-Only Vote Toggle (`POST /api/v1/reviews/:id/vote`)

1. `ReviewService.toggleHelpfulVote(reviewId, userId)` memeriksa baris `review_votes` menggunakan kunci unik `@@unique([reviewId, userId])`.
2. **Jika sudah ada**: Jalankan `prisma.$transaction([reviewVote.delete(...), review.update({ helpfulVotes: { decrement: 1 } })])` dan kembalikan `{ helpful: false }`.
3. **Jika belum ada**: Jalankan `prisma.$transaction([reviewVote.create(...), review.update({ helpfulVotes: { increment: 1 } })])` dan kembalikan `{ helpful: true }`.
4. Hanya mendukung sinyal positif (*helpful*). Kolom `helpfulCount` dan `notHelpfulCount` di skema Prisma **tidak digunakan** oleh kode runtime saat ini (semua operasi menggunakan kolom `helpfulVotes`).

### 3.3 Moderasi Admin (`AdminReviewController`)

1. **`GET /api/v1/admin/reviews?page=1&limit=10&status=...`**:
   - Memeriksa `req.user.primaryRole !== 'ADMIN'`.
   - Mengambil seluruh ulasan lintas status (atau difilter `status`), diurutkan `createdAt: 'desc'`, menyertakan relasi `media`, beserta metadata paginasi dari `createPaginationMeta(total, page, limit)`.
2. **`PUT /api/v1/admin/reviews/:id/status?status=PUBLISHED|HIDDEN|DELETED`**:
   - Memeriksa `req.user.primaryRole !== 'ADMIN'`.
   - Memvalidasi parameter query `status` terhadap array `['PUBLISHED', 'HIDDEN', 'DELETED']` (`400 BAD_REQUEST` jika tidak valid).
   - Memperbarui kolom `Review.status` secara langsung di `ReviewPrismaService`.

> [!WARNING] Implementation Note
> Audit keamanan dan logika menemukan **7 temuan kritis (termasuk 3 bug P0)** yang harus segera ditangani dan wajib dipahami oleh tim backend maupun frontend:
>
> 1. **[P0] `SUPER_ADMIN` Terkunci Permanen dari Seluruh Endpoint Moderasi**: Di `AdminReviewController` baris 33 dan 69, pengecekan dilakukan secara hardcoded dengan `if (req.user.primaryRole !== 'ADMIN')` (tanpa menggunakan `PermissionsGuard` maupun daftar role platform). Karena `AuthClaimsService` menetapkan `primaryRole = 'SUPER_ADMIN'` untuk akun Super Admin, seluruh **Super Admin** akan selalu ditolak dengan `403 FORBIDDEN` pada `GET /api/v1/admin/reviews` dan `PUT /api/v1/admin/reviews/:id/status`!
> 2. **[P0] Role Penjual Salah Mapping (`'VENDOR'`) & Zero Shop Ownership Check pada `addComment`**: Di `CommentController.addComment()` baris 28, kode memeriksa `req.user.primaryRole === 'VENDOR' ? 'SELLER' : ...`. Padahal nama role aktual di `AuthClaimsService.ROLE_PRIORITY` adalah **`VENDOR_OWNER`** dan **`VENDOR_STAFF`** (tidak ada role bernama `'VENDOR'`). Akibatnya, seluruh balasan penjual selalu tersimpan dengan `role: 'BUYER'` (lencana *"Penjual"* tidak pernah muncul; Super Admin pun ikut tersimpan sebagai `'BUYER'`). Selain itu, **tidak ada pengecekan kepemilikan toko** (`review.shopId`) maupun validasi apakah `review.status === 'PUBLISHED'`.
> 3. **[P0] `deleteComment` Membaca `req.user.role` (Selalu `undefined`) & Salah HTTP Status**: Di `CommentController.deleteComment()` baris 46, kode membaca `const role = req.user.role`. Pada payload JWT aktual (`AuthClaimsService` + `JwtAuthGuard`), properti `role` **tidak ada** (hanya ada `primaryRole`), sehingga `role` selalu bernilai `undefined`. Dampaknya:
>    - Seluruh **Admin dan Super Admin tidak dapat menghapus komentar pengguna lain** — hanya pemilik komentar sendiri yang bisa menghapus.
>    - Saat ditolak di `CommentService.deleteComment()` baris 77, kode melempar `BadRequestAppException(..., ErrorCode.FORBIDDEN)` sehingga respons mengembalikan **HTTP 400** dengan `error.code: "FORBIDDEN"` (bukan HTTP `403 Forbidden`).
>    - Parameter rute `:reviewId` pada `DELETE /reviews/:reviewId/comments/:commentId` tidak pernah diteruskan ke `CommentService` ataupun diverifikasi terhadap `comment.reviewId`.
> 4. **Duplikasi Balasan Komentar di `GET /api/v1/reviews` (`getProductReviews`)**: Pada `ReviewService.getProductReviews()` baris 680–683, query memuat `comments: { where: { isDeleted: false }, include: { replies: { where: { isDeleted: false } } } }` **tanpa filter `parentId: null`**. Akibatnya, setiap balasan (*reply*) muncul **dua kali** di respons JSON: sekali di dalam array `parent.replies` dan sekali lagi sebagai komentar tingkat atas di array `review.comments`! Selain itu, jika komentar induk di-soft-delete (`isDeleted: true`), anak balasannya ikut muncul yatim di tingkat atas.
> 5. **TOCTOU Race Condition pada Vote & Tanpa Anti-Self-Vote**:
>    - `toggleHelpfulVote()` melakukan `findUnique` di luar transaksi lalu menjalankan `$transaction` create/delete. Klik ganda cepat dapat memicu bentrokan `P2002` (saat create ganda) atau `P2025` (saat delete ganda) yang menghasilkan **HTTP 500**.
>    - Tidak ada pengecekan apakah `reviewId` benar-benar ada/berstatus `PUBLISHED` sebelum `create`, dan **tidak ada pencegahan *self-vote*** (penulis ulasan bisa menekan *helpful* pada ulasannya sendiri).
> 6. **Kebocoran Privasi & Moderasi pada `GET /api/v1/reviews/:id`**: `ReviewService.getReviewById()` mengembalikan `userId: review.userId` secara mentah (tidak disamarkan menjadi `'***'` walaupun `review.isAnonymous === true`), mengembalikan `subOrderId` internal kepada pengguna terautentikasi mana pun (tidak membatasi hanya untuk pemilik/admin), dan tidak memfilter `status === 'PUBLISHED'` (ulasan `HIDDEN`/`DELETED` masih dapat dibaca langsung bila mengetahui ID-nya).
> 7. **Tidak Ada DTO Validasi pada Komentar**: `CommentController.addComment()` memakai tipe TypeScript inline `@Body() body: { content: string; parentId?: string }` tanpa kelas DTO `class-validator`. Klien dapat mengirim `content: ""`, spasi kosong, atau string sangat panjang tanpa ditolak `ValidationPipe`, serta dapat membalas komentar induk yang sudah di-soft-delete (`parentComment.isDeleted === true`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Pengguna mencoba membalas balasan (level 2, `parentComment.parentId !== null`) | `CommentService.addComment()` menolak secara eksplisit | `400 BAD_REQUEST` | Komentar tidak dibuat; kedalaman 1 level terjaga. |
| `parentId` tidak ditemukan atau milik `reviewId` berbeda | Ditolak di `CommentService.addComment()` | `400 BAD_REQUEST` | Komentar tidak dibuat. |
| `SUPER_ADMIN` mengakses `GET /admin/reviews` atau `PUT /admin/reviews/:id/status` | Ditolak karena `primaryRole !== 'ADMIN'` | `403 FORBIDDEN` | Akses moderasi Super Admin terblokir (Bug P0 #1). |
| `ADMIN` atau `SUPER_ADMIN` menghapus komentar pengguna lain | `req.user.role` bernilai `undefined` → gagal cek `role !== 'ADMIN'` | `400 FORBIDDEN` | Komentar gagal dihapus (Bug P0 #3). |
| `PUT /admin/reviews/:id/status` dengan `id` tidak ada di DB | Prisma `review.update()` melempar `P2025` tanpa ditangani sebagai `NotFoundAppException` | `500 INTERNAL_SERVER_ERROR` | Tidak ada perubahan state. |
| `PUT /admin/reviews/:id/status` dengan `status` di luar enum | Validasi manual menolak sebelum query Prisma | `400 BAD_REQUEST` | Tidak ada perubahan state. |
| `POST /reviews/:id/vote` pada `reviewId` yang tidak ada | Gagal foreign key constraint saat `reviewVote.create()` | `500 INTERNAL_SERVER_ERROR` | Transaksi di-rollback otomatis. |
| Klik ganda `POST /reviews/:id/vote` secara bersamaan | Request kedua gagal `P2002` (saat create) atau `P2025` (saat delete) | `500 INTERNAL_SERVER_ERROR` | Transaksi kedua di-rollback; `helpfulVotes` tetap konsisten karena operasi berada dalam `$transaction`. |

---

## 5. Concurrency & Race Conditions

1. **Vote Toggle Race Condition (`POST /api/v1/reviews/:id/vote`)**:
   - Meskipun operasi `create/delete` vote dan `increment/decrement` `helpfulVotes` sudah dibungkus dalam satu `prisma.$transaction([...])` (sehingga counter tidak mungkin melenceng dari jumlah baris `review_votes`), tahap pemeriksaan `findUnique()` berada di luar transaksi. Dua klik bersamaan akan menyebabkan request kedua gagal dengan error database (`P2002` atau `P2025`) yang bocor sebagai HTTP 500.
   - **Mitigasi Rekomendasi**: Pindahkan pengecekan ke dalam *interactive transaction* atau tangkap `P2002`/`P2025` sebagai respons idempoten/konflik yang ramah, serta terapkan *in-flight lock* di tombol *Membantu* pada frontend.
2. **Soft-Delete Komentar Induk Bersamaan dengan Balasan Baru**:
   - Karena `addComment()` tidak memeriksa `parentComment.isDeleted` dan tidak menggunakan transaksi penguncian, balasan baru dapat terikat ke induk yang baru saja di-soft-delete.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**:
  - Moderasi ulasan (`AdminReviewController`) **tidak** mencatat siapa Admin yang mengubah status, kapan diubah, ataupun alasan moderasi (*moderation reason*).
  - Penghapusan komentar mempertahankan baris di `review_comments` dengan `isDeleted: true` dan `updatedAt`.
- **Domain Events**:
  - `CommentService`, `toggleHelpfulVote()`, dan `AdminReviewController` **tidak** memancarkan domain event `EventEmitter2` apa pun (tidak ada notifikasi ke pembeli saat penjual membalas ulasan, dan tidak ada `review.rating.updated` saat Admin memoderasi ulasan).
- **Sinyal Monitoring**:
  - Pantau rasio respons `403 FORBIDDEN` pada `/api/v1/admin/reviews*` dan `400 FORBIDDEN` pada `DELETE /api/v1/reviews/:reviewId/comments/:commentId` sebagai indikator langsung dampak bug RBAC P0.
  - Pantau error `500` pada `POST /api/v1/reviews/:id/vote` untuk mendeteksi frekuensi klik ganda / *race condition* vote.

---

## 7. Referensi Silang

- Dampak moderasi yang hilang ke agregat rating: [Rating Engine & Sinkronisasi Produk](./rating-engine-and-product-sync.md)
- Referensi API Komentar & Moderasi: [Comments & Admin Moderation API](../30-api-reference/comments-and-admin-moderation.md)
- Katalog Permission & RBAC Review: [Permission Catalog](../40-security/permission-catalog.md)
- Audit Celah Keamanan & RBAC: [2026 Review Security & RBAC Gap Audit](../99-history/2026-review-security-and-rbac-gap-audit.md)
- UI Moderasi Admin & Balasan Vendor: [B2B Vendor & Admin Review UI](../60-frontend-integration/b2b-vendor-and-admin-review-ui.md)
- Keputusan Arsitektur Threading Komentar: [ADR-0007 One-Level Comment Threading & Soft-Delete](../90-decisions/ADR-0007-one-level-comment-threading-and-soft-delete.md)
