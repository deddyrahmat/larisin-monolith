---
title: "ADR-0003: Strategy Pattern 5-Driver Nodemailer & Resolusi Template Handlebars 3 Tingkat"
module: notification-module
doc_type: adr
status: accepted
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/prisma/notification/schema.prisma
---

# ADR-0003: Strategy Pattern 5-Driver Nodemailer & Resolusi Template Handlebars 3 Tingkat

## Context and Problem Statement

Email transaksional dan keamanan (OTP, invoice pesanan, status pengiriman, verifikasi toko, penarikan saldo) adalah kanal komunikasi paling kritis di Larisin. Pada fase pengembangan dan produksi, tim membutuhkan:

1. Fleksibilitas berpindah antar penyedia email transaksional (Mailtrap/SMTP lokal, Resend, Brevo, SendGrid, hingga mode tanpa jaringan `console`) hanya lewat konfigurasi `.env` tanpa mengubah kode aplikasi maupun menambah banyak SDK vendor.
2. Desain email HTML responsif bergaya e-commerce yang konsisten (*branded header/footer*), mendukung format mata uang Rupiah dan zona waktu WIB, serta tetap aman merender notifikasi baru bahkan sebelum template khusus dibuat atau disimpan di database.

---

## Decision Drivers

- **Zero Vendor Lock-In**: Bebas mengganti penyedia SMTP/relay email melalui satu variabel `MAIL_DRIVER`.
- **Developer Experience (DX) Lokal**: Mode `console` memungkinkan pengembangan tanpa akun SMTP berbayar.
- **Konsistensi Visual & Keamanan XSS HTML**: Layout `base.hbs` + partial `header.hbs`/`footer.hbs` menjaga branding seragam, sementara auto-escaping Handlebars mencegah injeksi HTML dari input pengguna (seperti nama toko atau alamat).
- **Graceful Degradation Tanpa Seeder**: `NotificationModule` memiliki 0 seeder untuk tabel `notification_templates`; sistem harus tetap mampu merender email profesional dari file disk `.hbs`.

---

## Considered Options

- **Opsi 1 — SDK Native Masing-Masing Provider + React Email / MJML Build Pipeline**: Memasang `resend`, `@sendgrid/mail`, `@getbrevo/brevo`, serta pipeline kompilasi JSX/MJML terpisah.
- **Opsi 2 — Nodemailer Tunggal (5-Driver SMTP Strategy) + Resolusi Template Handlebars 3 Tingkat (DB → Disk `.hbs` → Generic Inline HTML)**: Seluruh provider disatukan lewat protokol SMTP Nodemailer dan template dirender secara dinamis dengan Handlebars + 15 custom helper.

---

## Decision Outcome

Opsi terpilih: **Opsi 2 — 5-Driver Strategy Pattern pada `EmailService` (`nodemailer`) dipadukan dengan 3-Tier Handlebars Resolution pada `EmailTemplateService`**.

### Detail Implementasi Aktual

1. **5-Driver Strategy (`src/modules/notification/service/channels/email/email.service.ts:7-59`)**:
   - Mendukung `MAIL_DRIVER`: `smtp` (default), `resend` (`smtp.resend.com:465`, TLS), `brevo` (`smtp-relay.brevo.com:587`), `sendgrid` (`smtp.sendgrid.net:587`, `user: 'apikey'`), dan `console` (log ringkas ke stdout, mengembalikan `messageId: console-<timestamp>`).
2. **3-Tier Template Resolution (`email-template.service.ts:165-217`)**:
   - **Tier 1 (Database Override)**: Query `prisma.notificationTemplate.findUnique({ where: { type } })`.
   - **Tier 2 (Filesystem `.hbs`)**: Membaca `templates/email/${type.toLowerCase().replace(/_/g, '-')}.hbs` dari 26 file di `templates/email/` (3 struktural: `base.hbs`, `partials/header.hbs`, `partials/footer.hbs`; 20 aktif terpetakan; 3 orphaned).
   - **Tier 3 (Generic Inline HTML Fallback)**: HTML generik berisi `{{title}}`, `{{body}}`, dan tombol `{{actionUrl}}` jika Tier 1 & 2 tidak ditemukan.
   - Hasil body dibungkus oleh `this.baseTemplate` via `new handlebars.SafeString(bodyHtml)` dan dilengkapi **15 custom helper** (`formatRupiah`, `formatDate`, `eq`, `neq`, `or`, `and`, `gt`, `gte`, `lt`, `lte`, `multiply`, `add`, `json`, `defaultVal`, `concat`).

> [!WARNING] Implementation Note: Empat Bug & Utang Teknis Terverifikasi pada Desain Ini
> 1. **Pembajakan Kredensial `SMTP_PASS` oleh API Key Provider Lain (`TD-15`, `email.service.ts:26-29,56`)**: `apiKey` selalu dibaca dari `RESEND_API_KEY || BREVO_API_KEY || SENDGRID_API_KEY` lalu dipakai di `pass: apiKey || SMTP_PASS` **meski `MAIL_DRIVER=smtp`**. Jika developer memiliki `RESEND_API_KEY` tersisa di `.env` saat ingin memakai Mailtrap (`MAIL_DRIVER=smtp`), autentikasi SMTP akan gagal.
> 2. **HTML-Escaping pada Email Subject (`TD-16`, `email-template.service.ts:213-214`)**: `handlebars.compile(subjectTemplate)` memakai mode escape default. Nama toko seperti `Toko A & B` berubah menjadi `Toko A &amp; B` di baris subjek email plain-text! Perbaikan: kompilasi subjek dengan `{ noEscape: true }` ditambah sanitasi `replace(/[\r\n]+/g, ' ')` untuk mencegah SMTP header injection.
> 3. **Keterbatasan Skema `NotificationTemplate.type @unique` (`schema.prisma:199`)**: Constraint `@unique` tunggal pada kolom `type` menghalangi penyimpanan template multi-bahasa (`locale`: `id`, `en`) atau multi-versi untuk satu `NotificationType` (seharusnya `@@unique([type, locale])`).
> 4. **Disk Read & Re-Compile Tanpa Cache Per Email (`email-template.service.ts:183-201`)**: Hanya `base.hbs` dan partial `header`/`footer` yang di-cache di memori; file `.hbs` body dibaca dari disk (`fs.readFile`) dan dikompilasi ulang (`handlebars.compile`) pada **setiap** pengiriman email. Selain itu, terdapat **3 file `.hbs` orphaned** (`otp.hbs`, `vendor-order-cancel-requested.hbs`, `vendor-withdrawal-requested.hbs`) karena tidak memiliki nilai enum yang cocok.

### Positive Consequences

- **Ketergantungan NPM Minimal**: Cukup `nodemailer` dan `handlebars` tanpa membebani bundle dengan 3-4 SDK HTTP vendor email.
- **Zero-Seeder Resilience**: Aplikasi langsung bisa mengirim 20 jenis email ber-layout lengkap begitu dijalankan tanpa perlu menjalankan seeder database terlebih dahulu.
- **Override Dinamis Tanpa Deploy**: Admin (di masa depan) dapat mengubah copywriting email melalui tabel `notification_templates` tanpa membangun ulang aplikasi.

### Negative Consequences

- **Tidak Memanfaatkan Fitur HTTP API Provider**: Jalur SMTP tidak memberi akses native ke fitur modern seperti batch API Resend/Brevo, webhook delivery event terstruktur, atau manajemen template di dashboard vendor.
- **Overhead I/O & CPU pada Traffic Tinggi**: Pembacaan file `.hbs` dan `handlebars.compile()` berulang per email dapat menjadi bottleneck ketika trafik promo/flash sale melonjak.
- **Rawan Regresi Konfigurasi Env**: Logika pemilihan kredensial saat ini kurang terisolasi per driver (`TD-15`).

### Revisit Triggers

1. Segera perbaiki `switch (this.driver)` untuk kredensial (`TD-15`), `{ noEscape: true }` + strip `\r\n` pada subject (`TD-16`), serta tambahkan in-memory `Map<NotificationType, TemplateDelegate>` cache untuk file `.hbs`.
2. Migrasi constraint `NotificationTemplate` menjadi `@@unique([type, locale])` sebelum mendukung multibahasa (ID/EN).
3. Evaluasi HTTP API transport (mis. Resend REST API) jika tim membutuhkan pelacakan webhook bounce/complaint/open rate secara akurat.

---

## Pros and Cons of the Options

### Opsi 1: Multi-SDK Native + React Email / MJML

- **Good**, karena akses penuh ke fitur HTTP API tiap vendor dan pengalaman authoring template modern berbasis komponen.
- **Bad**, karena menambah kompleksitas build step, memperbanyak dependensi eksternal, dan memperlambat migrasi awal.

### Opsi 2: 5-Driver Nodemailer + 3-Tier Handlebars (Dipilih)

- **Good**, karena satu abstraksi SMTP untuk 5 driver, mudah dipakai lokal via `console`, dan memiliki fallback 3 tingkat yang tahan terhadap tabel DB kosong.
- **Bad**, karena perlu disiplin ekstra pada caching template di memori, escaping plain-text subject, dan isolasi env per driver.

---

## Referensi Silang

- [Multi-Channel Delivery & Templates Flow](../20-business-flows/multi-channel-delivery-and-templates.md)
- [Local Setup & Email Configuration](../50-guides/local-setup-and-configuration.md)
- [Common Pitfalls](../50-guides/common-pitfalls.md)
