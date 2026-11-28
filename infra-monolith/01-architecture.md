# 01 — Architecture Overview

> **Standar Arsitektur**: Modular Monolith Enterprise 2026  
> **Runtime Environment**: Containerized Node.js 24 LTS Slim (`node:24-slim`)  
> **Prinsip Utama**: *Clean Architecture*, *Separation of Concerns*, *Zero Waste Resources*, *Standardized API Responses*  

---

## 1. Filosofi Desain

Infrastruktur ini dirancang khusus untuk modular monolith Larisin, menggantikan topologi microservice polyrepo lama dengan runtime terpadu namun tetap menjamin batasan domain yang ketat (*loose coupling, high cohesion*).

### Pilar Arsitektur:
1. **Unified Application Runtime**: Seluruh 9 domain modular (`user`, `vendor`, `product-catalog`, `order`, `payment`, `review`, `blog`, `chat`, `notification`) berjalan dalam satu proses NestJS performa tinggi berbasis Fastify.
2. **Database-per-Module Rule**: Tetap menerapkan pemisahan database individual untuk masing-masing domain dalam satu engine PostgreSQL 16. Mencegah tight database joins dan menjaga otonomi model.
3. **Containerized Node 24 LTS Runtime**: Developer di laptop lokal terisolasi dari friksi versi Node host (seperti perbedaan v20/v22 lokal). Runtime container menjalankan Node.js 24 LTS dengan patch keamanan terbaru.
4. **In-Process Event-Driven Architecture**: Menggunakan `@nestjs/event-emitter` (`EventEmitter2`) sebagai bus komunikasi antar-domain secara asinkron tanpa overhead jaringan broker eksternal.

---

## 2. Diagram Topologi Runtime

```
┌───────────────────────────────────────────────────────────────────────────┐
│                       DOCKER ENVIRONMENT (INTERNAL NETWORK)               │
│                                                                           │
│   ┌───────────────────────────────────────────────────────────────────┐   │
│   │               larisin-monolith-app (Node 24 LTS)                  │   │
│   │                                                                   │   │
│   │   [Fastify HTTP:8010] ─── [EventEmitter2 In-Process Bus]          │   │
│   │            │                                                      │   │
│   │   ┌────────┴────────┐                                             │   │
│   │   │  Prisma Clients │ (9 Dedicated Domain Clients)                │   │
│   │   └────────┬────────┘                                             │   │
│   └────────────┼──────────────────────────┬───────────────────────────┘   │
│                │ DNS: postgres:5432       │ DNS: redis:6379               │
│                ▼                          ▼                               │
│   ┌──────────────────────────┐    ┌───────────────────────────┐           │
│   │ larisin-monolith-postgres│    │   larisin-monolith-redis  │           │
│   │     (PostgreSQL 16)      │    │         (Redis 7)         │           │
│   │  9 Databases Terisolasi  │    │ Cache, Lock, Online State │           │
│   └────────────┬─────────────┘    └─────────────┬─────────────┘           │
└────────────────┼────────────────────────────────┼─────────────────────────┘
                 │ Port Host: 5433                │ Port Host: 6379
                 ▼                                ▼
       [DBeaver / DataGrip]               [RedisInsight GUI]
```

---

## 3. Komponen Runtime & Port Mapping

| Service | Container Name | Port Container | Port Host | Tujuan |
|---|---|---|---|---|
| **Application** | `larisin-monolith-app` | `8010` | `8010` | REST API, WebSocket Chat, Worker Cron & Swagger UI |
| **PostgreSQL** | `larisin-monolith-postgres` | `5432` | `5433` | Primary persistent storage untuk 9 modular database |
| **Redis** | `larisin-monolith-redis` | `6379` | `6379` | Distributed cache, rate limiter, session storage & presence |
| **Mailtrap** | *(Cloud Sandbox)* | `2525` | — | Virtual SMTP sandbox untuk pengujian OTP & email transaksi |

---

## 4. Strategi Pengiriman Email & OTP (Mailtrap Sandbox)

- Modul `notification` mengimplementasikan strategi driver modular (`smtp`, `resend`, `brevo`, `sendgrid`, `console`).
- Di lingkungan local development dan staging, default driver adalah `smtp` mengarah ke **Mailtrap Sandbox** (`sandbox.smtp.mailtrap.io:2525`).
- Seluruh OTP verifikasi registrasi dan konfirmasi pesanan ditangkap aman di dashboard Mailtrap tanpa risiko kebocoran ke email nyata pengguna.
- Menghilangkan kebutuhan container lokal mock mail (seperti Mailpit), menghemat konsumsi memori dan port laptop.

---

## 5. Event-Driven: Mengapa In-Process Menggantikan Kafka?

Pada arsitektur microservices lama, event antar-layanan memerlukan broker Apache Kafka + ZooKeeper / KRaft:
- **Masalah Kafka Lama**: Menelan >2 GB memori JVM, waktu start lambat (15-30 detik), sering corrupt jika laptop mati mendadak (*exit code 1*).
- **Solusi Monolith Modern**: Asynchronous event dispatching ditangani oleh **`@nestjs/event-emitter` (`EventEmitter2`)**:
  - Nol latency serialisasi jaringan (in-memory execution).
  - Menghemat ~2 GB RAM laptop developer.
  - Tetap mempertahankan *Separation of Concerns*: module subscriber tidak perlu tahu implementasi internal module publisher.
  - Siap di-switch kembali ke broker eksternal (Kafka / RabbitMQ / Cloud PubSub) melalui adapter interface jika skala traffic membutuhkan pemisahan proses fisik di masa depan.

---

## 6. Model Database Terisolasi (Database-per-Module)

Meskipun menggunakan satu engine PostgreSQL 16 yang sama, isolasi modular tetap dijaga ketat dengan 9 database fisik terpisah:

1. `larisin_users`: Akun pengguna, otentikasi JWT, RBAC & PBAC permissions, master wilayah Indonesia.
2. `larisin_vendors`: Profil toko vendor, rekening bank toko terenkripsi, kurir pengiriman, dompet seller, vendor staff & audit logs.
3. `larisin_products`: Katalog produk, varian dinamis JSON, rating agregat Bayesian, carousel banner promosi.
4. `larisin_orders`: Konfigurasi platform global (komisi 2%), voucher promo resmi, checkout multi-toko, parent & sub-orders.
5. `larisin_payments`: Rekonsiliasi transaksi, callback webhook Midtrans Sandbox, status pembayaran.
6. `larisin_notifications`: Riwayat notifikasi user, dispatch log email/push, template pesan.
7. `larisin_blogs`: Artikel blog MDX, kategori, tags, dan tautan embed produk.
8. `larisin_reviews`: Ulasan pembeli terverifikasi, rating bintang, dan feedback balasan penjual.
9. `larisin_chats`: Room chat real-time pembeli & penjual, lampiran media, unread message counts.
