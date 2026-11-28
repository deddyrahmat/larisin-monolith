# 03 — Maintenance & Operations Guide

Panduan pemeliharaan, operasional rutin, dan troubleshooting kesehatan infrastruktur modular monolith Larisin.

---

## 1. Prinsip Operasional

Infrastruktur modular monolith Larisin didesain dengan prinsip **Deterministic Environment**:
- Tidak ada state tersembunyi (*hidden state*).
- Setiap service memiliki isolasi jaringan yang jelas melalui Docker bridge network.
- Database terisolasi per domain modular untuk menjaga integritas data.
- Seeding data bersifat *idempotent* (dapat dijalankan berulang tanpa merusak integritas sistem).

---

## 2. Pemeriksaan Rutin (Health Audit)

### 2.1 Cek Seluruh Container yang Sedang Berjalan

```bash
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
```

Status yang diharapkan:
- `larisin-monolith-app`: `Up ... (healthy/running)`
- `larisin-monolith-postgres`: `Up ... (healthy)`
- `larisin-monolith-redis`: `Up ... (healthy)`

### 2.2 Inspeksi Log Layanan Spesifik

```bash
# Log aplikasi NestJS
docker logs --tail 100 -f larisin-monolith-app

# Log PostgreSQL
docker logs --tail 100 larisin-monolith-postgres

# Log Redis
docker logs --tail 100 larisin-monolith-redis
```

---

## 3. Prosedur Restart & Pemulihan

### 3.1 Restart Aplikasi Tanpa Mengganggu Database

Jika Anda hanya ingin merestart proses NestJS di container `app`:

```bash
docker compose -f infra-monolith/docker-compose.yml restart app
```

### 3.2 Full Stack Restart

Jika stack mengalami perlambatan memori atau network glitch:

```bash
docker compose -f infra-monolith/docker-compose.yml down
docker compose -f infra-monolith/docker-compose.yml up -d
```

### 3.3 Hard Reset Database (Fresh Start)

> [!WARNING]
> Perintah berikut akan menghapus seluruh data pada volume Docker PostgreSQL dan Redis. Gunakan hanya saat Anda ingin mengulang dari baseline kosong!

```bash
# 1. Hentikan container dan hapus volumes
docker compose -f infra-monolith/docker-compose.yml down -v

# 2. Nyalakan kembali stack (init-db.sql akan dieksekusi otomatis)
docker compose -f infra-monolith/docker-compose.yml up -d

# 3. Jalankan master seeding data
docker compose -f infra-monolith/docker-compose.yml exec app npm run seed
```

---

## 4. Prosedur Rebuild Image (Dependency & Dockerfile Update)

Jika terjadi perubahan pada `package.json`, penambahan dependency npm baru, atau update pada `Dockerfile`:

```bash
# Rebuild image development tanpa cache lama
docker compose -f infra-monolith/docker-compose.yml build --no-cache app

# Nyalakan kembali dengan image terbaru
docker compose -f infra-monolith/docker-compose.yml up -d --force-recreate app
```

---

## 5. Prosedur Backup & Restore Data Lokal

Untuk menyimpan snapshot data testing:

### Backup Satu Database Domain (Contoh: User DB)
```bash
docker exec larisin-monolith-postgres pg_dump -U postgres -d larisin_users > backup_users.sql
```

### Restore Database dari File Backup
```bash
docker exec -i larisin-monolith-postgres psql -U postgres -d larisin_users < backup_users.sql
```
