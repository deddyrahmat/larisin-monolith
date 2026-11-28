# 04 — Troubleshooting Guide

Panduan pemecahan masalah teknis yang sering ditemui pada lingkungan containerized Node 24 LTS Larisin Monolith.

---

## 1. Port 5433 atau 6379 Bentrok (Port Collision)

### Gejala:
```
Error response from daemon: driver failed programming external connectivity on endpoint larisin-monolith-postgres: Bind for 0.0.0.0:5433 failed: port is already allocated
```

### Penyebab:
Ada container Docker lain atau proses native PostgreSQL di laptop host yang mengikat port `5433` atau `6379`.

### Solusi:
Di Windows PowerShell:
```powershell
# Cari PID proses yang mengikat port 5433
netstat -ano | findstr :5433

# Matikan proses tersebut jika merupakan container yatim atau proses lama:
taskkill /PID <PID_NUMBER> /F
```
Atau bersihkan container Docker yang masih menggantung:
```bash
docker ps -a
docker stop <CONTAINER_ID>
```

---

## 2. Error EBUSY pada Folder `/app/dist` saat Startup

### Gejala:
```
Error: EBUSY: resource busy or locked, rmdir '/app/dist'
```

### Penyebab:
Di versi Docker Compose lama, direktori `/app/dist` dimount sebagai anonymous volume. Karena `/app/dist` adalah titik mount Linux, perintah compiler `rmdir /app/dist` ditolak oleh kernel Linux dengan error `EBUSY`.

### Solusi:
Pastikan konfigurasi `infra-monolith/docker-compose.yml` **tidak** menyertakan `- /app/dist` pada blok `volumes`. Cukup mount:
```yaml
volumes:
  - ../src:/app/src
  - ../scripts:/app/scripts
  - /app/node_modules
```

---

## 3. Circular Dependency / ReferenceError di ESM

### Gejala:
```
ReferenceError: Cannot access 'VendorModule' before initialization
```

### Penyebab:
Pada Node.js 24 ESM (`"type": "module"`), Temporal Dead Zone (TDZ) ditegakkan secara ketat pada import circular (`VendorModule` <-> `OrderModule` <-> `ProductCatalogModule`).

### Solusi:
Gunakan helper `forwardRef` dari `@nestjs/common`:
```typescript
import { Module, forwardRef } from '@nestjs/common';

@Module({
  imports: [
    forwardRef(() => VendorModule),
    forwardRef(() => OrderModule),
    // ...
  ]
})
```

---

## 4. Prisma Schema Push Memerlukan Datasource URL

### Gejala:
```
Error: The datasource.url property is required in your Prisma config file when using prisma db push.
```

### Penyebab:
Arsitektur modular monolith Larisin menggunakan 9 database terpisah (`larisin_users`, `larisin_vendors`, dll). Skema Prisma tidak memiliki hardcoded URL di file `schema.prisma`.

### Solusi:
Saat menjalankan `prisma db push`, berikan argumen `--url`:
```bash
npx prisma db push --schema=src/prisma/user/schema.prisma --url="$USER_DATABASE_URL" --accept-data-loss
```
Entrypoint script `docker-entrypoint.sh` telah diprogram untuk otomatis menyertakan `--url` yang sesuai untuk setiap modul.

---

## 5. Line Ending Windows (CRLF vs LF) pada Script Shell

### Gejala:
```
/usr/local/bin/docker-entrypoint.sh: line 2: $'\r': command not found
```

### Penyebab:
Git di Windows secara default dapat mengubah line separator file `.sh` menjadi CRLF (`\r\n`).

### Solusi:
1. Dockerfile Larisin secara otomatis menjalankan sanitasi line ending:
   ```dockerfile
   RUN sed -i 's/\r$//' /app/docker-entrypoint.sh
   ```
2. Anda juga dapat menormalisasi file secara manual sebelum commit:
   ```powershell
   (Get-Content docker-entrypoint.sh -Raw).Replace("`r`n", "`n") | Set-Content docker-entrypoint.sh -NoNewline
   ```
