---
title: "ADR-0004: Penggunaan In-Process EventEmitter2 Menggantikan Apache Kafka untuk Domain Events Lokal"
module: user-module
doc_type: adr
status: accepted
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/service/user.service.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/notification/service/notification.listener.ts
---

# ADR-0004: Penggunaan In-Process EventEmitter2 Menggantikan Apache Kafka untuk Domain Events Lokal

## Context and Problem Statement

Pada desain polyrepo microservices sebelumnya, komunikasi asinkron antar-domain (seperti `user.created`, `user.registered`, `user.staff_invited`, `user.status_updated`, dan `security.alert`) dikirim melalui broker pesan Apache Kafka. Setelah sistem beralih ke arsitektur modular monolith, menjalankan kluster Kafka + Zookeeper/KRaft di lingkungan development maupun VPS produksi skala awal mengonsumsi memori > 2 GB RAM, memperlambat *startup time*, dan menambah titik kegagalan operasional.

---

## Decision Drivers

- **Efisiensi sumber daya VPS & lokal**: Meminimalkan kebutuhan RAM dan kompleksitas kontainer Docker untuk pengembangan lokal maupun produksi tahap awal.
- **Decoupling antar-modul**: `UserModule` dan `AuthModule` tetap dapat memancarkan *domain events* tanpa bergantung langsung pada seluruh *side-effect* di modul lain.
- **Kecepatan eksekusi HTTP**: Tugas sampingan seperti pengiriman email selamat datang atau notifikasi peringatan keamanan tidak boleh memblokir respons HTTP utama terlalu lama.

---

## Considered Options

- **Opsi 1**: Mempertahankan broker eksternal Apache Kafka atau RabbitMQ.
- **Opsi 2**: Menggunakan `@nestjs/event-emitter` (`EventEmitter2`) in-process.
- **Opsi 3**: Menggunakan antrean persisten berbasis Redis (`BullMQ` / Redis Streams) yang memanfaatkan infrastruktur Redis yang sudah ada.

---

## Decision Outcome

Opsi terpilih untuk fase modular monolith saat ini: **Opsi 2 (`@nestjs/event-emitter` / `EventEmitter2` in-process)**.

Domain events pada sub-sistem User & Auth (`user.registered`, `user.created`, `user.updated`, `user.status_updated`, `user.deleted`, `user.staff_invited`, `security.alert`) dipancarkan melalui `eventEmitter.emit(...)` dan dikonsumsi oleh `@OnEvent(...)` pada `NotificationListener` maupun listener modul lain di dalam proses yang sama.

### Positive Consequences

- **Penghematan infrastruktur drastis**: Menghemat > 2 GB RAM dan menghilangkan beban operasional broker Kafka/Zookeeper.
- **Developer Experience cepat**: Developer baru cukup menjalankan PostgreSQL dan Redis untuk menguji seluruh alur event secara lokal.
- **Zero network serialization overhead**: Payload event dikirim sebagai objek JavaScript langsung di memori.

### Negative Consequences

- **Non-durable (tidak persisten di memori)**: Semua event yang sedang diproses oleh listener asinkron akan **hilang permanen** apabila pod/proses Node.js mengalami *crash*, OOM kill, atau *restart* saat deployment. Tidak ada *dead-letter queue (DLQ)* maupun mekanisme *automatic retry* bawaan.
- **Single-instance only (tidak terdistribusi)**: Event yang dipancarkan oleh Replica A hanya diterima oleh listener di dalam Replica A, tidak dapat didistribusikan ke worker khusus di instance lain.
- **Silent gap jika tidak ada listener**: Jika sebuah event dipancarkan tanpa ada subscriber yang terdaftar, `EventEmitter2` tidak memunculkan error. Event `user.status_updated` dan `user.deleted` kini ditangani `AuthLifecycleListener` melalui `emitAsync`; pencabutan sesi/trusted device selesai sebelum operasi service kembali, dan error diteruskan ke pemanggil.

> [!WARNING] Implementation Note
> `AuthLifecycleListener` mencabut sesi Redis (`AuthSessionStore.revokeAllUserSessions`) dan trusted device ketika akun dinonaktifkan atau dihapus. Karena event tetap in-process dan tidak durable, proses yang mati sebelum listener selesai dapat tetap memerlukan pemulihan operasional.

### Revisit Triggers (Pemicu Migrasi ke BullMQ / Redis Streams)

Tim wajib memigrasikan event kritis (terutama notifikasi transaksional, pencabutan sesi keamanan, dan webhook finansial) dari `EventEmitter2` ke **BullMQ / Redis Streams** (dengan pola *Transactional Outbox* bila diperlukan) apabila:

1. Deployment produksi berjalan pada **lebih dari 1 replica/pod** atau memisahkan *background worker process* dari HTTP server.
2. Terjadi insiden kehilangan event akibat *rolling restart* yang memengaruhi kepuasan pelanggan atau kepatuhan keamanan (misalnya email undangan staf, alert keamanan, atau pencabutan sesi gagal terkirim).
3. Dibutuhkan *exponential backoff retry*, *rate-limited email queue*, dan *Dead-Letter Queue (DLQ)* yang dapat dipantau di dashboard operasional.

---

## Pros and Cons of the Options

### Opsi 1: Apache Kafka / RabbitMQ

- **Baik, karena** sangat durable, mendukung *event replay*, dan siap untuk skala lintas banyak microservice.
- **Buruk, karena** *over-engineered* untuk modular monolith tunggal, berat di RAM, dan menambah kompleksitas DevOps yang tinggi.

### Opsi 2: In-Process `EventEmitter2` (Dipilih Saat Ini)

- **Baik, karena** ringan, nol dependensi infrastruktur baru, dan sangat cepat dikembangkan.
- **Buruk, karena** tidak persisten (hilang saat restart), tanpa retry/DLQ otomatis, dan hanya berlaku dalam satu proses Node.js.

### Opsi 3: BullMQ / Redis Streams

- **Baik, karena** durable menggunakan Redis yang sudah tersedia di stack Larisin, mendukung retry otomatis, DLQ, dan pemisahan worker lintas instance.
- **Buruk, karena** membutuhkan konfigurasi queue/processor, serialisasi payload, serta monitoring job queue tambahan; disiapkan sebagai target migrasi fase berikutnya sesuai *Revisit Triggers* di atas.
