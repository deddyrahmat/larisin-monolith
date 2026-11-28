---
title: "ADR-0004: Server-First ISR (revalidate=60) & 4-Scenario Graceful Degradation"
module: blog-module
doc_type: adr
status: accepted
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
---

# ADR-0004: Server-First ISR (`revalidate=60`) & 4-Scenario Graceful Degradation

## Context and Problem Statement

Konten blog pada Storefront (`apps/storefront`) dan aplikasi Blog (`apps/blog`) merupakan pintu masuk utama trafik organik SEO sekaligus bagian dari *first-paint* beranda e-commerce Larisin. Pada percobaan awal dengan React 19 + Next.js 16, tim menemukan tiga masalah produksi:

1. **React Hydration Mismatch & CLS**: Pengurutan PostgreSQL hanya berdasarkan `publishedAt DESC` menghasilkan urutan non-deterministik ketika beberapa artikel memiliki timestamp identik (misalnya hasil seeding), sementara `useQuery` client-side pada landing page memicu skeleton flash dan pergeseran tata letak (CLS).
2. **Dead-End UX saat Backend Gangguan / Kosong / 404**: Ketika monolith sedang restart, database belum di-seed, pencarian mengembalikan 0 hasil, atau tautan lama rusak, pengunjung melihat layar error teknis yang langsung meningkatkan *bounce rate*.
3. **Hydration Image Race Condition**: Gambar yang selesai dimuat dari cache sebelum React selesai hydration gagal memicu `onLoad` (sesuai W3C DOM3) lalu tertimpa timer fallback destruktif.

---

## Decision Drivers

- **Zero CLS & Zero Hydration Error**: Render SSR dan hidrasi awal React 19 harus 100% deterministik.
- **High Availability untuk Pengunjung Publik**: Pengunjung tidak boleh melihat layar putih atau kode error teknis meskipun monolith timeout atau database baru pertama kali di-deploy.
- **Indeksabilitas SEO Prima**: Konten artikel dan sorotan beranda wajib tersedia penuh pada HTML awal dari server.
- **Retensi & Konversi**: Halaman kosong maupun slug tidak ditemukan harus tetap mengarahkan konsumen ke artikel populer atau promo belanja.

---

## Considered Options

- **Opsi 1**: Terapkan **Server-First ISR (`revalidate = 60`)** dengan tie-breaker sorting deterministik (`publishedAt DESC, id DESC`), larangan `useQuery` redundan di `BlogHighlights.tsx`, **Protokol 4-Scenario Graceful Degradation** (timeout 5s `AbortSignal`), dan `SafeImage` berbasis callback ref `node.complete` (zero-timeout).
- **Opsi 2**: Pure Client-Side Rendering (CSR) dengan React Query + loading skeleton untuk seluruh widget dan halaman blog.
- **Opsi 3**: Static Site Generation (SSG) penuh saat build time tanpa ISR maupun fallback runtime.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena menggabungkan kecepatan dan kualitas SEO dari rendering sisi server, ketahanan penuh terhadap gangguan backend, serta konsistensi DOM yang ketat pada React 19.

- **Backend Determinism**: `BlogService.findAllPublic`, `findRelated`, dan `findPublished` mengunci `orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }]`.
- **Server-First Storefront**: `page.tsx` melakukan SSR/ISR (`revalidate = 60`) dan menyuntikkan `initialArticles` langsung ke `BlogHighlights.tsx`; cache publik diisolasi dari event `larisin:auth-reset`.
- **4-Scenario Graceful Degradation**:
  1. Timeout `5s` (`AbortSignal`) / backend offline → `FALLBACK_ARTICLES`.
  2. Database online namun unseeded (`total === 0` tanpa filter) → 4 artikel kurasi.
  3. Pencarian sah 0 hasil → Empty state ramah + jalan pintas tag + 2 artikel populer.
  4. `404 NOT_FOUND` pada slug → `not-found.tsx` ramah konsumen (kotak cari + kupon Rp 100.000 + 4 Pilar Belanja Aman + 3 rekomendasi artikel).

### Positive Consequences

- **0ms Skeleton Flash & Zero CLS** pada beranda Storefront (`apps/storefront`) serta peningkatan skor Core Web Vitals (LCP/CLS).
- **Zero Hydration Error** karena urutan artikel dari PostgreSQL bersifat deterministik dan tidak ditimpa ulang oleh refetch client-side saat mount.
- Pengalaman konsumen tetap mulus dan mampu mengonversi trafik bahkan saat monolith mengalami gangguan jaringan sementara atau saat slug artikel lama dihapus.

### Negative Consequences

- **Jendela Staleness hingga 60 Detik**: Artikel yang baru dipublikasikan, disunting, atau dihapus di Admin CMS membutuhkan waktu maksimal 60 detik sebelum terefleksi di halaman ISR Storefront (kecuali ditambahkan *on-demand revalidation*).
- **Pemeliharaan Data Kurasi `FALLBACK_ARTICLES`**: Tim frontend perlu memperbarui konten fallback lokal secara berkala agar tetap relevan dengan promo dan katalog produk terkini.
- **Potensi Menutupi Kegagalan Backend Jika Tidak Dimonitor**: Fallback otomatis dapat menyembunyikan outage backend dari mata pengguna; karena itu kegagalan fetch SSR tetap wajib dicatat di log server/observability agar tim on-call segera mendapat alert.
- **Revisit Trigger**: Tinjau ulang keputusan ini untuk menambahkan *On-Demand ISR Revalidation* (`revalidateTag` / `revalidatePath`) melalui webhook/listener `article.published`, `article.updated`, dan `article.deleted` apabila tim editorial membutuhkan publikasi instan `< 5 detik` (misalnya saat peluncuran kampanye flash sale besar).

---

## Pros and Cons of the Options

### Opsi 1: Server-First ISR (`revalidate=60`) + Tie-Breaker DB + 4-Scenario Fallback

- **Good**, karena SEO optimal, 0ms skeleton flash, bebas Hydration Mismatch, dan tetap *graceful* saat backend bermasalah.
- **Bad**, karena ada jeda propagasi maksimal 60 detik dan membutuhkan pemeliharaan fallback lokal + monitoring alert backend.

### Opsi 2: Pure CSR dengan React Query

- **Good**, karena data selalu langsung dari browser tanpa kompleksitas ISR Next.js.
- **Bad**, karena merusak SEO indeksasi awal, menyebabkan skeleton flash & CLS pada landing page, dan meningkatkan beban request klien langsung ke monolith.

### Opsi 3: Pure SSG Build-Time

- **Good**, karena HTML 100% statis dan sangat cepat dari CDN.
- **Bad**, karena setiap artikel baru atau koreksi typo di CMS memaksa rebuild dan redeploy aplikasi Next.js secara penuh, tidak layak untuk portal editorial aktif.
