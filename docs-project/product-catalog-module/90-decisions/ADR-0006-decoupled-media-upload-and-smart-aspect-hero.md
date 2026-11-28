---
title: "ADR-0006: Unggah Media Terpisah ke File Gateway dan Smart Aspect-Aware Hero Rendering"
module: product-catalog-module
doc_type: adr
status: accepted
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
---

# ADR-0006: Unggah Media Terpisah ke File Gateway dan *Smart Aspect-Aware Hero Rendering*

## Context and Problem Statement

Pada versi awal era microservice, endpoint pembuatan/pembaruan produk dan banner mencampur payload JSON bisnis dengan berkas biner dalam satu request `multipart/form-data`. Pola tersebut menimbulkan beberapa masalah serius di Fastify + NestJS 12:

1. Validasi `class-validator` untuk array bersarang (`variantTypes`, `variants`) pada form-data harus melalui *stringified JSON* yang rapuh.
2. Kegagalan validasi bisnis (misalnya `slug` duplikat atau `sequence` banner bentrok) menyebabkan pengguna harus mengunggah ulang berkas gambar/video berulang kali.
3. Di sisi tampilan B2C, banner yang diunggah tim marketing sering memiliki rasio tidak seragam (misalnya `16:9` alih-alih `16:6` untuk desktop atau `2:1` untuk mobile), sehingga teks penting di pinggir banner terpotong oleh `object-cover` atau menyebabkan *Cumulative Layout Shift (CLS)* ketika daftar banner kosong.

---

## Decision Drivers

- **Clean Architecture & Pure JSON Domain Endpoints**: Memisahkan transport biner (*multipart stream* & *multipart video upload*) dari mutasi entitas domain `Product` dan `Banner`.
- **Isolasi Token & Storage Multi-Modul**: Menggunakan `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')` agar otorisasi unggah ke File Gateway (`FILE_GATEWAY_BASE_URL`, port `:8001`) terisolasi per modul.
- **Zero-CLS & Zero Cropped Promo Text di Storefront B2C**: Menjaga stabilitas layout beranda dengan rasio kontainer terkunci dan penanganan adaptif terhadap gambar berasio berbeda.

---

## Considered Options

- **Opsi 1**: Tetap menerima `multipart/form-data` langsung di `POST /products`, `PATCH /products/:id`, `POST /admin/banners`, dan `PUT /admin/banners/:id`.
- **Opsi 2**: Memisahkan seluruh unggah biner ke endpoint media khusus (`ProductMediaController` pada `/api/v1/products/:productId/media/{image,video/initiate,video/complete}` dan `BannersController.uploadMedia` pada `POST /api/v1/admin/banners/media?target=desktop|mobile`), menjadikan endpoint entitas **Pure JSON**, serta menerapkan **Smart Aspect-Aware Rendering** (`resolveBannerFitMode` ambang 10% di atas `bg-slate-200`) dan **Hero Resilience 3-Slide Fallback** di Storefront B2C.
- **Opsi 3**: Memaksa klien mengunggah langsung ke MinIO via Presigned URL tanpa melalui `FileUploaderService`.

---

## Decision Outcome

Opsi terpilih: **Opsi 2**, karena menyederhanakan validasi DTO Pure JSON, mendukung unggah video multipart berkapasitas besar, dan melindungi UX beranda Storefront B2C dari *layout shift* maupun pemotongan teks promo.

### Positive Consequences

- Endpoint `POST`/`PATCH /api/v1/products` dan `POST`/`PUT`/`PATCH /api/v1/admin/banners` menerima Pure JSON yang bersih, mudah diuji, dan bebas beban buffering file biner saat validasi gagal.
- `BannersController.uploadMedia` mengembalikan metadata `target` (`desktop` | `mobile`) dan `recommendedAspectRatio` (`16:6` | `2:1`) dengan validasi MIME ketat (`jpeg`, `png`, `webp`, `avif`, maks `5 MB`).
- Storefront B2C otomatis memilih `object-cover` (selisih rasio `≤ 10%`) atau `object-contain` + *ambient blur backdrop* (selisih `> 10%`) dan merender 3 slide fallback saat banner kosong (zero CLS).

### Negative Consequences

- **[P0 Security Gap Aktual]**: Saat ekstraksi ke `ProductMediaController`, dekorator `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan verifikasi kepemilikan produk **terlewat** pada ketiga rute `products/:productId/media/*`. Selain itu, `MediaUploadRateLimiter` belum terpasang di `ProductMediaController` maupun `BannersController.uploadMedia`.
- **Potensi File Yatim (*Orphan Media*)**: Karena unggah media terpisah dari penyimpanan produk/banner dan `ProductCatalogService.update()`/`remove()` saat ini belum memanggil penghapusan berkas ke File Gateway, file yang batal disimpan atau diganti dapat menumpuk di MinIO.
- **Beban Ekstra Dua Langkah di Klien**: Klien harus menjalankan 2 langkah (upload media → kirim URL di JSON) dan menangani state *in-progress* dengan rapi.
- **Revisit Trigger**: Segera pasang `JwtAuthGuard` + `PermissionsGuard` + `MediaUploadRateLimiter` pada `ProductMediaController` (prioritas P0), serta jadwalkan mekanisme *orphan storage garbage collection* ketika volume penyimpanan MinIO bertumbuh signifikan.

---

## Pros and Cons of the Options

### Opsi 1: Multipart Terpadu di Endpoint Entitas

- **Good**, karena klien cukup mengirim satu HTTP request.
- **Bad**, karena merusak validasi DTO bersarang, memaksa unggah ulang saat error bisnis, dan tidak cocok untuk unggah video multipart bertahap.

### Opsi 2: Decoupled Media Endpoints + Smart Aspect-Aware Hero (Terpilih)

- **Good**, karena memisahkan tanggung jawab biner vs bisnis, mendukung gambar + video multipart, menjaga validasi Pure JSON, dan memastikan visual Hero Banner selalu rapi tanpa CLS.
- **Bad**, karena membutuhkan disiplin keamanan pada controller media terpisah dan kebijakan pembersihan berkas yatim di storage.

### Opsi 3: Direct-to-MinIO Presigned URL untuk Semua Gambar

- **Good**, karena melepas seluruh trafik biner dari server NestJS.
- **Bad**, karena kehilangan pipeline auto-compress WebP dan validasi MIME terpusat di File Gateway (`:8001`).

---

## Tautan Terkait

- Alur Unggah Media Produk & Banner: [product-and-banner-media.md](../20-business-flows/product-and-banner-media.md)
- Referensi API Media Uploads: [media-uploads.md](../30-api-reference/media-uploads.md)
- Integrasi B2C Smart Aspect-Aware Hero: [b2c-catalog-and-pdp-ux.md](../60-frontend-integration/b2c-catalog-and-pdp-ux.md)
- Panduan Patch P0 `ProductMediaController`: [protecting-a-catalog-endpoint.md](../50-guides/protecting-a-catalog-endpoint.md)
