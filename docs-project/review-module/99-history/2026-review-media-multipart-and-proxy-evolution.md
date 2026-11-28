---
title: "Record Histori: Evolusi Upload Media Ulasan, Monolith /part Proxy & Deterministic Fallback"
module: review-module
doc_type: history
status: resolved
owner: "@team-review"
incident_date: 2026-10-25
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review-media.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/modules/review/service/review.scheduler.ts
  - src/main.ts
supersedes:
  - docs/MIGRASI_MEDIA_UPLOAD_FRONTEND.md
  - docs/review-module/02-business-flows.md
---

# Record Histori: Evolusi Upload Media Ulasan, Monolith `/part` Proxy & Deterministic Fallback

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Evolusi**: `2026-10-25`
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Sejalan dengan kebijakan *Decoupled Uploads 2026*, pengunggahan foto dan video ulasan dipisahkan dari payload JSON `POST /api/v1/reviews` ke `ReviewMediaController` yang berintegrasi dengan File Gateway eksternal. Pada implementasi awal multipart video, browser klien kerap mengalami kegagalan saat fase `complete` akibat kendala CORS `ETag` pada Object Storage (MinIO) serta respons `initiate` yang mengembalikan array `parts` kosong. Tim menambahkan endpoint proxy **`POST /api/v1/reviews/:reviewId/media/video/part`**, **deterministic part fallback**, serta **idempotent completion** untuk mencapai tingkat keberhasilan upload video yang deterministik di semua lingkungan.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

1. **Header `ETag` Terblokir CORS pada Direct Presigned PUT**: Browser mengunggah chunk video 5 MB langsung ke Presigned URL MinIO, tetapi ketika bucket MinIO tidak mengirim `Access-Control-Expose-Headers: ETag`, JavaScript `fetch`/`axios` di browser selalu membaca `response.headers.get('ETag') === null`. Tanpa `ETag` valid per part, panggilan `completeMultipartUpload` di S3/MinIO selalu ditolak.
2. **Array `parts` Kosong dari File Gateway**: Pada beberapa jalur konfigurasi File Gateway, respons `/files/video/multipart/initiate` hanya mengembalikan `upload_id` dan `file_path` tanpa daftar presigned URL `parts[]`, sehingga loop iterasi part di frontend berhenti dengan `0` chunk terunggah.
3. **Kegagalan Retry Fase `complete` & Risiko Hilangnya Teks Ulasan**:
   - Apabila koneksi seluler putus sesaat setelah server menyelesaikan `complete` tetapi sebelum browser menerima respons, *retry* kedua sempat ditolak karena status sesi sudah berubah menjadi `COMPLETED`.
   - Jika upload media gagal setelah `POST /api/v1/reviews` sukses, penutupan modal otomatis membuat pembeli gagal menambahkan foto atau mencoba submit ulang yang ditolak sebagai ulasan duplikat.
4. **CORS Error pada Rendering Aset MinIO**: Penggunaan `axios.get(url, { responseType: 'blob' })` (yang membawa `withCredentials: true`) serta hydration race condition (`onLoad` tidak terpicu pada gambar ter-cache) menyebabkan gambar ulasan gagal tampil.

---

## 3. Solusi yang Diterapkan

Seluruh perbaikan berikut terverifikasi pada `src/modules/review/controller/review-media.controller.ts` dan `src/core/infrastructure/file-gateway/file-gateway.adapter.ts`:

1. **Deterministic Part Fallback pada `POST .../video/initiate`**:
   - Menormalisasi field `snake_case` File Gateway (`upload_id`, `file_path`, `part_number`, `upload_url`) ke `camelCase`.
   - Apabila `initiateData.parts` kosong atau bukan array, backend secara deterministik membentuk `Array.from({ length: totalParts }, (_, idx) => ({ partNumber: idx + 1, uploadUrl: '' }))` dengan `totalParts = Math.ceil(fileSize / 5MB)`.
2. **Monolith Proxy `POST /api/v1/reviews/:reviewId/media/video/part`**:
   - Menerima `multipart/form-data` (`sessionId`, `partNumber`, `file`), memverifikasi kepemilikan sesi & `reviewId`, memindahkan status sesi dari `INITIATED` → `UPLOADING`, lalu meneruskan chunk server-to-server melalui `FileUploaderService.uploadVideoPart()` → `FileGatewayAdapter.uploadMultipartPart()` (timeout 120s).
   - Server membaca `etag` langsung dari respons File Gateway dan mengembalikannya ke frontend dalam JSON `{ partNumber, etag }`, menghilangkan ketergantungan pada CORS `Access-Control-Expose-Headers: ETag` di browser.
3. **Idempotent Completion & Hourly Cleanup**:
   - `POST .../video/complete` memeriksa `if (session.status === 'COMPLETED' && session.publicUrl)` dan langsung mengembalikan record `ReviewMedia` yang sudah ada.
   - `POST .../video/abort` dan cron `ReviewScheduler.cleanupExpiredVideoSessions()` (`EVERY_HOUR`) membersihkan sesi terbengkalai (> 24 jam) di File Gateway & PostgreSQL.
4. **Resiliensi UX & Rendering Media di Frontend**:
   - Eksekusi paralel foto + video (`Promise.all`), *Non-Destructive Post-Submit Recovery* pada `WriteReviewModal`, serta *Atomic Edit Quota Protection* pada `EditReviewModal`.
   - Standar rendering universal: elemen native `<img />` / `<video />`, larangan Axios blob fetch, guard `node.complete`, `resolveImageUrl()`, dan fallback Inline SVG.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Alur Pipeline Media: [Media Upload Pipeline](../20-business-flows/media-upload-pipeline.md)
- Referensi Endpoint Media: [API Upload Media Ulasan](../30-api-reference/review-media-upload.md)
- Panduan Frontend Media: [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md) · [B2C Product Reviews & Media UX](../60-frontend-integration/b2c-product-reviews-and-media-ux.md)
- Keputusan Arsitektur: [ADR-0005: Review-First Multipart Video & File Gateway](../90-decisions/ADR-0005-review-first-multipart-video-and-file-gateway.md)
