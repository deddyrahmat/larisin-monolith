---
title: "Record Histori: Audit Forensik Keamanan, RBAC & Integritas Data Review Module (2026-11-24)"
module: review-module
doc_type: history
status: open
owner: "@team-review"
incident_date: 2026-11-24
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/notification/service/notification.listener.ts
  - scripts/seed/seed-user.ts
---

# Record Histori: Audit Forensik Keamanan, RBAC & Integritas Data `review-module` (2026-11-24)

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Audit Forensik**: `2026-11-24`
- **Status**: **Terbuka (*Open*)** — Baseline resmi untuk pelacakan tiket remediasi tim Backend & Security Engineering.
- **Ringkasan**: Dalam penyusunan dokumentasi terverifikasi kode (`docs-project/review-module/`), dilakukan audit menyeluruh baris-per-baris terhadap seluruh controller, service, DTO, listener, scheduler, dan integrasi RBAC pada `src/modules/review/`. Audit mengidentifikasi **15 temuan nyata terverifikasi kode** yang dikelompokkan dalam tingkat keparahan **P0 (Blocker Produksi)** hingga **P3 (Technical Debt / Observability)**.

---

## 2. Daftar Temuan Forensik (P0 – P3)

### 2.1 Temuan P0 — Blocker Produksi (Keamanan, RBAC & Integritas Rating)

| ID | Lokasi Kode | Temuan Forensik | Dampak Aktual | Rekomendasi Remediasi |
| --- | --- | --- | --- | --- |
| **REV-SEC-01** | `admin.review.controller.ts` (L33, L69) & `scripts/seed/seed-user.ts` | Pemeriksaan manual `req.user.primaryRole !== 'ADMIN'`. Tidak memakai `PermissionsGuard` / `@RequirePermissions()`, dan belum ada permission `review:*` di `seed-user.ts`. | **Lockout total `SUPER_ADMIN`**: seluruh akun admin hasil seeding (`admin@larisin.com`, `ops.lead@larisin.com`, `cs.supervisor@larisin.com`) memiliki `primaryRole: 'SUPER_ADMIN'` sehingga terkena `403 Forbidden` pada `GET` & `PUT /api/v1/admin/reviews`. | Seed permission RBAC `review:read_all` & `review:moderate` di `seed-user.ts`, pasang `PermissionsGuard` + `@RequirePermissions(...)`, atau sementara izinkan `['ADMIN', 'SUPER_ADMIN']`. |
| **REV-SEC-02** | `comment.controller.ts` (L27–32) & `auth-claims.service.ts` | Pemetaan role memakai `req.user.primaryRole === 'VENDOR' ? 'SELLER' : req.user.primaryRole === 'ADMIN' ? 'ADMIN' : 'BUYER'`. Tidak ada verifikasi kepemilikan toko (`review.shopId`). | Akun penjual nyata (`VENDOR_OWNER`, `VENDOR_STAFF`) dan `SUPER_ADMIN` selalu tersimpan sebagai **`role: 'BUYER'`**, sehingga badge **"Balasan Penjual"** rusak dan siapa saja dapat menyamar/membalas lintas toko. | Map `['VENDOR_OWNER', 'VENDOR_STAFF']` → `'SELLER'` (wajib verifikasi kepemilikan `review.shopId` via `tenant_permissions` / `VENDOR_CONTRACT`) dan `['ADMIN', 'SUPER_ADMIN']` → `'ADMIN'`. |
| **REV-SEC-03** | `comment.controller.ts` (L46), `comment.service.ts` (L76–82) & `jwt-auth.guard.ts` (L64) | `deleteComment()` membaca `const role = req.user.role;` padahal `JwtAuthGuard` menyuntikkan `primaryRole`, bukan `role`. Selain itu, penolakan otorisasi melempar `BadRequestAppException` (400) dengan `ErrorCode.FORBIDDEN`. | `role` selalu `undefined` sehingga **Admin & Super Admin tidak bisa menghapus komentar pengguna lain** (moderasi komentar lumpuh). HTTP status juga salah (400 alih-alih 403). | Gunakan `req.user.primaryRole` (termasuk `SUPER_ADMIN`) atau `PermissionsGuard`, dan ganti `BadRequestAppException` menjadi `ForbiddenAppException` (HTTP 403). |
| **REV-SEC-04** | `admin.review.controller.ts` (L85–90) | `PUT /api/v1/admin/reviews/:id/status` memanggil `this.prisma.review.update(...)` langsung tanpa `ReviewService.recalculateProductAggregate()` dan tanpa emit `review.rating.updated`. | Ulasan berstatus `HIDDEN` atau `DELETED` **tetap masuk hitungan** `ProductRatingAggregate` dan `Product.rating` / `Product.reviewCount` sampai ada review baru pada produk tersebut. | Delegasikan perubahan status ke `ReviewService.moderateReviewStatus()` yang mengeksekusi update + `recalculateProductAggregate()` + emit `review.rating.updated` pasca-commit. |

### 2.2 Temuan P1 — Validasi Input, Privasi PII & Proteksi Upload Media

| ID | Lokasi Kode | Temuan Forensik | Dampak Aktual | Rekomendasi Remediasi |
| --- | --- | --- | --- | --- |
| **REV-VAL-05** | `review.controller.ts` (L56) & `review.service.ts` (L295) | `POST /api/v1/reviews` memakai `@Body() body: any` tanpa DTO `class-validator`; rating diproses dengan `Number(rating) \|\| 5`. | Klien dapat mengirim `rating: 99` atau `rating: -5` (merusak agregat `rating99Count` / rata-rata) atau rating kosong yang otomatis berubah menjadi bintang 5, serta teks kosong atau melebihi batas karakter. | Buat `CreateReviewDto` (`@IsInt()`, `@Min(1)`, `@Max(5)`, `@MaxLength(150)` title, `@MinLength(10)` `@MaxLength(1000)` content/body). |
| **REV-PRI-06** | `review.controller.ts` (L80–84) & `review.service.ts` (L434–502) | `GET /api/v1/reviews/:id` hanya memakai `JwtAuthGuard` tanpa cek kepemilikan, tanpa filter `status === 'PUBLISHED'`, dan tanpa masking `userId` saat `isAnonymous === true`. | **Kebocoran IDOR & Privasi Anonim**: pengguna terautentikasi mana pun dapat membaca `userId` asli dari ulasan anonim maupun membaca ulasan berstatus `HIDDEN`/`DELETED` hanya dengan mengetahui/menebak `reviewId`. | Terapkan masking `userId: '***'` saat `isAnonymous && review.userId !== requesterId`, dan blokir akses ulasan `HIDDEN`/`DELETED` bagi non-owner/non-admin. |
| **REV-MED-07** | `review-media.controller.ts` (L29–70, L74–147) | `uploadPhoto()` memanggil `uploadImageFromRequest()` (bukan `uploadWithPolicy()` dengan validasi *magic bytes* & dimensi), tanpa `MediaUploadRateLimiter`, tanpa batas 5 foto / 1 video, tanpa cek batas ukuran 10 MB / 50 MB, dan tanpa cek `editableUntil` atau `editCount`. | Pengguna dapat mengunggah foto/video tanpa batas jumlah kapan saja (bahkan setelah lewat 30 hari atau setelah kuota edit habis) serta rentan *MIME spoofing* dan *storage flooding*. | Migrasi `uploadPhoto` ke `uploadWithPolicy()`, pasang `MediaUploadRateLimiter`, validasi `fileSize <= 50MB` di `video/initiate`, tegakkan kuota 5 foto + 1 video, serta validasi jendela waktu aktif. |
| **REV-MED-08** | `review-media.controller.ts` (L407–411) & `review.service.ts` (L573–580) | `deleteMedia()` dan `updateReview()` (`mediaToRemove`) hanya menghapus baris `ReviewMedia` di DB tanpa menghapus file fisik di File Gateway. | Menimbulkan *orphan objects* di Object Storage (MinIO/S3) dan file yang mengandung PII pembeli tetap dapat diakses via URL publik lama. | Panggil `FileGatewayAdapter.deleteFile(fileId)` (atau jadwalkan penghapusan asinkron/retensi privat) ketika media dihapus. |
| **REV-CON-09** | `review.service.ts` (L339–402) | `recalculateProductAggregate()` memancarkan `eventEmitter.emit('review.rating.updated')` di dalam callback `prisma.$transaction(...)` (sebelum commit) dan belum memasang *advisory lock* per `productId`. | Potensi event "hantu" bila transaksi rollback serta risiko *lost update* agregat saat lonjakan ulasan serentak pada satu produk. | Pindahkan `emit()` setelah `$transaction` selesai commit dan gunakan `pg_advisory_xact_lock(hashtext(productId))`. |

### 2.3 Temuan P2 — Bug Fungsional, Kontrak API & Anti-DoS

| ID | Lokasi Kode | Temuan Forensik | Dampak Aktual | Rekomendasi Remediasi |
| --- | --- | --- | --- | --- |
| **REV-BUG-10** | `review.service.ts` (L680–683) | Query `comments` di `getProductReviews()` tidak menyertakan `parentId: null` pada klausa `where` tingkat atas. | Balasan komentar level 2 muncul **dua kali** di payload API (di dalam `parent.replies[]` sekaligus di root `review.comments[]`). | Tambahkan `where: { isDeleted: false, parentId: null }` pada relasi root `comments`. |
| **REV-BUG-11** | `review.controller.ts` (L106) & `review.service.ts` (L667–670) | Query `sort=highest` dan `sort=lowest` di-map menjadi `sortBy: 'latest'`. Selain itu parameter `limit` tidak dibatasi batas atas (`Math.min(limit, 50)`) padahal setiap review memicu `userContract.getUser()` (N+1). | Opsi sorting rating tertinggi/terendah tidak bekerja dan parameter `?limit=10000` dapat memicu amplifikasi beban ke `UserModule`. | Tambahkan dukungan `orderBy: { rating: 'desc' \| 'asc' }`, clamp `limit` maksimal `50`, dan ganti N+1 `getUser` dengan batch lookup. |
| **REV-BUG-12** | `review.service.ts` (L404–432) | `toggleHelpfulVote()` tidak memblokir pengguna melakukan vote pada ulasannya sendiri dan tidak memverifikasi `review` ada sebelum transaksi (melempar Prisma `P2025` 500 jika ID tidak ada). | Pembeli bisa menaikkan skor `helpfulVotes` ulasannya sendiri; ID invalid memicu HTTP 500. | Verifikasi eksistensi review (`404 REVIEW_NOT_FOUND`) dan blokir `review.userId === userId` (`403 FORBIDDEN`). |
| **REV-BUG-13** | `comment.controller.ts` (L23) & `comment.service.ts` (L52–60) | `addComment()` tidak memakai DTO validation dan tidak memiliki rate limiter; `content: ""` atau payload sangat besar dapat tersimpan. | Celah komentar kosong dan spam komentar tanpa batas. | Tambahkan `CreateCommentDto` (`@IsNotEmpty()`, `@MaxLength(1000)`) serta throttle per user. |

### 2.4 Temuan P3 — Kelengkapan Event Consumer & Kebersihan Skema

| ID | Lokasi Kode | Temuan Forensik | Dampak Aktual | Rekomendasi Remediasi |
| --- | --- | --- | --- | --- |
| **REV-OBS-14** | `review.scheduler.ts` (L53) & `notification.listener.ts` | `ReviewScheduler` memancarkan `review.reminder` (D+3/D+14/D+25) dan `ReviewService` memancarkan `review.created`, tetapi `NotificationListener` **belum memiliki handler** `@OnEvent('review.reminder')` maupun `@OnEvent('review.created')`. | Event pengingat ulasan dan notifikasi ulasan baru bagi penjual terbuang tanpa diproses ke email/push/in-app. | Tambahkan `@OnEvent('review.reminder')` dan `@OnEvent('review.created')` pada `NotificationListener` beserta `idempotencyKey`. |
| **REV-CLN-15** | `review.service.ts` (L232–237), `update-review.dto.ts` (L25–34) & `schema.prisma` (L48–49) | (a) Write-time self-healing memberi grace period `+24h` meski pesanan > 30 hari; (b) `UpdateReviewDto` memvalidasi `@MinLength(10)` pada `body` tetapi tidak pada `content`; (c) kolom `helpfulCount`/`notHelpfulCount` dan `ProductRatingAggregate.totalSold` tidak pernah ditulis; (d) `admin.review.controller.ts` menerima `status` via `@Query` dan tidak menangani `P2025`. | Inkonsistensi kontrak minor dan kolom mati di skema database. | Selaraskan validasi 30 hari & DTO `content`/`body`, tangani `NotFoundAppException` pada moderasi admin, dan bersihkan/aktifkan kolom skema yang tidak terpakai. |

---

## 3. Ringkasan Prioritas Eksekusi

```mermaid
flowchart LR
    P0["Sprint 1 (P0): Fix Admin SUPER_ADMIN + Comment Role/Delete + Admin Rating Recalc"] --> P1["Sprint 2 (P1): CreateReviewDto + IDOR Masking + Media Policy/RateLimit + Post-Commit Emit"]
    P1 --> P2["Sprint 3 (P2): Fix Duplicate Replies + Sort Highest/Lowest + Batch User Lookup + Self-Vote Guard"]
    P2 --> P3["Sprint 4 (P3): NotificationListener review.reminder & review.created + Schema Cleanup"]
```

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Katalog Hak Akses & RBAC: [Permission Catalog](../40-security/permission-catalog.md)
- Kontrol Keamanan: [Security Controls](../40-security/security-controls.md)
- Panduan Integrasi B2B (mitigasi sementara): [B2B Vendor & Admin Review UI](../60-frontend-integration/b2b-vendor-and-admin-review-ui.md)
- RFC Terdahulu: [2026 Fix Flow Review Produk RFC & Status](./2026-fix-flow-review-product-rfc-and-status.md)
