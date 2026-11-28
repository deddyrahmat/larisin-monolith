---
title: Alur Audit Aktivitas Toko & Pemeliharaan Terjadwal (Shop Activity Audit & Maintenance)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/audit/shop-audit.publisher.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/vendor/service/vendor-maintenance.scheduler.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/core/services/report-exporter.service.ts
---

# Alur Audit Aktivitas Toko & Pemeliharaan Terjadwal (Shop Activity Audit & Maintenance)

Dokumen ini menjelaskan arsitektur pencatatan audit operasional toko (*Shop Activity Audit Trail*) yang bersifat asinkron dan non-blocking menggunakan `ShopAuditPublisher` dan `ShopActivityAuditListener`, mekanisme kueri dan ekspor laporan XLSX/CSV *in-memory* tanpa membebani object storage (MinIO), serta cron pemeliharaan harian (`VendorMaintenanceScheduler`) dengan *distributed lock* Redis dan penghapusan bergulir bertahap (*chunked rolling purge*).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan jejak akuntabilitas operasional (*siapa mengubah apa, kapan, dan dari IP mana*) bagi pemilik toko yang memiliki banyak staf, sekaligus menjaga performa database PostgreSQL jangka panjang dengan membatasi jendela kueri default (30 hari) dan menghapus log usang secara berkala (default retensi 180 hari) tanpa memicu *table lock*.
- **Aktor Terlibat**:
  - **Pemilik & Staf Toko**: Menjalankan mutasi operasional (profil toko, staf, peran, produk, promosi, pesanan, keuangan) yang otomatis terekam.
  - **Pengguna Berizin Baca (`shop:read`)**: Melihat daftar riwayat aktivitas toko (`GET /api/v1/vendors/:shopId/activity-logs`).
  - **Pengguna Berizin Laporan (`report:read`)**: Mengekspor riwayat aktivitas ke Excel (`.xlsx`) atau CSV (`.csv`) melalui `GET /api/v1/vendors/:shopId/activity-logs/export`.
  - **Sistem (`ShopAuditPublisher`, `ShopActivityAuditListener`, `VendorMaintenanceScheduler`, `ReportExporterService`)**: Memproses event audit secara asinkron, menghasilkan file ekspor di memori, dan menjalankan jadwal pemeliharaan pukul 02:30 setiap hari.
- **Prakondisi**:
  - Kueri log aktivitas dilindungi `JwtAuthGuard`, `PermissionsGuard`, dan `@RequirePermissions({ action: 'shop:read', isTenantSpecific: true })`.
  - Ekspor log aktivitas dilindungi `@RequirePermissions({ action: 'report:read', isTenantSpecific: true })`.
  - Redis harus terhubung agar *distributed lock* pada `VendorMaintenanceScheduler` dapat diperoleh.

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Pencatatan Asinkron & Ekspor In-Memory

```mermaid
sequenceDiagram
    autonumber
    actor Actor as Vendor Owner / Staff
    participant Mod as Service Pemanggil (Vendor / Order / Catalog)
    participant Pub as ShopAuditPublisher
    participant Evt as EventEmitter2
    participant List as ShopActivityAuditListener (async: true)
    participant DB as PostgreSQL (shop_activity_logs)
    participant Ctrl as VendorStaffController
    participant Exp as ReportExporterService

    Note over Actor,DB: Alur A — Pencatatan Audit Non-Blocking
    Actor->>Mod: Eksekusi mutasi (mis. updateShop / inviteStaff)
    Mod->>Pub: emit({ shopId, actor, category, action, ... })
    Pub->>Evt: emit("vendor.activity.logged", payload)
    Note right of Pub: Fire-and-forget; tidak memblokir respons HTTP
    Evt-->>List: handleActivityLogged(payload)
    List->>DB: shopActivityLog.create({ actorSnapshots, category, action, ... })
    List->>List: Log "[SHOP_AUDIT] shop=... action=... actor=..."

    Note over Actor,Exp: Alur B — Ekspor Laporan XLSX / CSV (Zero MinIO)
    Actor->>Ctrl: GET /api/v1/vendors/:shopId/activity-logs/export?format=xlsx
    Ctrl->>DB: findMany({ where (default 30 hari), orderBy: desc, take: 5000 })
    Ctrl->>Exp: buildReportBuffer({ title, subtitle, columns, data, format })
    Exp-->>Ctrl: { buffer, contentType, filename } (in-memory Buffer)
    Ctrl-->>Actor: StreamableFile (bypass ResponseInterceptor JSON envelope)
```

### 2.2 Pemeliharaan Terjadwal Harian (`VendorMaintenanceScheduler`)

```mermaid
sequenceDiagram
    autonumber
    participant Cron as NestJS Cron (0 30 2 * * *)
    participant Sched as VendorMaintenanceScheduler
    participant Redis as Redis Store
    participant PSet as PLATFORM_SETTINGS_CONTRACT
    participant DB as PostgreSQL (Vendor DB)

    Cron->>Sched: handleDailyMaintenance() (02:30 setiap hari)
    Sched->>Redis: SET lock:vendor:maintenance-scheduler "1" EX 1800 NX
    alt Lock sudah dipegang instance lain
        Redis-->>Sched: null
        Sched-->>Cron: Skip eksekusi
    else Lock berhasil diperoleh
        Sched->>DB: shopStaffInvitation.updateMany(PENDING & expiresAt < now -> EXPIRED)
        Sched->>PSet: getEffectiveShopLimits() -> retentionDays (default 180)
        loop Sampai batch.length === 0
            Sched->>DB: shopActivityLog.findMany({ createdAt < cutoffDate, take: 2000 })
            Sched->>DB: shopActivityLog.deleteMany({ id: { in: ids } })
            Sched->>Sched: Jeda 100ms (non-blocking I/O breathing room)
        end
        Sched->>Redis: DEL lock:vendor:maintenance-scheduler (blok finally)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Penerbitan & Penyimpanan Log Audit (`ShopAuditPublisher` → `ShopActivityAuditListener`)

1. **Snapshot Identitas Aktor (Immutable)**: Saat event `vendor.activity.logged` diterima oleh `ShopActivityAuditListener` (`@OnEvent('vendor.activity.logged', { async: true })`), sistem menyimpan snapshot statis pada tabel `shop_activity_logs` di PostgreSQL (**bukan di MinIO/object storage**):
   - `actorUserId` (fallback `'system'`), `actorNameSnapshot` (fallback `'System'`), `actorEmailSnapshot` (fallback `'system@larisin.com'`), `actorRoleSnapshot` (fallback `'System'`).
   - Metadata jaringan: `ipAddress`, `userAgent`, `traceId`.
   - Snapshot memastikan histori tetap akurat meskipun di kemudian hari staf berganti nama, berganti peran, atau diberhentikan dari toko.
2. **Kategori Log (`ActivityLogCategory`)**: `PRODUCT`, `PROMOTION`, `ORDER`, `STAFF`, `SHOP`, `FINANCE`.
3. **Isolasi Kegagalan**: Seluruh proses insert dibungkus `try/catch` di dalam listener asinkron sehingga kegagalan penyimpanan audit tidak pernah menggagalkan transaksi bisnis utama.
4. **Indeks Basis Data**: Tabel `shop_activity_logs` diindeks pada `@@index([createdAt])` (untuk *rolling purge* cepat), `@@index([shopId, createdAt(sort: Desc)])`, dan `@@index([shopId, category, createdAt(sort: Desc)])`.

> [!WARNING] Implementation Note
> Terdapat ketidaksesuaian nama properti payload antara pemanggil dan listener pada kode aktual:
> - `ShopActivityAuditListener.handleActivityLogged()` (`src/modules/vendor/service/shop-activity-audit.listener.ts` baris 15–42) hanya membaca `payload.changes` dan `payload.targetLabel` (tidak memiliki fallback ke `payload.diff` maupun `payload.targetName`).
> - Sementara itu, `VendorService.updateShop()` dan seluruh method `VendorStaffService` memanggil `shopAuditPublisher.emit({ ..., diff, targetName })` alih-alih `changes` dan `targetLabel`.
> - Akibatnya, pada kode berjalan saat ini, kolom JSON `changes` pada `shop_activity_logs` akan tersimpan sebagai `null` untuk event yang dikirim menggunakan properti `diff`, dan `targetLabel` pada `SHOP_INFO_UPDATED` tersimpan `null` karena pengirim memakai `targetName`. Pemanggil baru disarankan mengisi `changes` dan `targetLabel` secara eksplisit hingga listener menyatukan fallback `changes ?? diff` dan `targetLabel ?? targetName`.

### 3.2 Kueri Log Aktivitas (`GET /api/v1/vendors/:shopId/activity-logs`)

- **Jendela Default Anti-Table-Scan 30 Hari**: Jika klien tidak mengirimkan `startDate` maupun `endDate`, sistem otomatis menetapkan filter `createdAt >= (hari ini - 30 hari, jam 00:00:00.000)`. Ini mencegah pemindaian penuh tabel (*full table scan*) pada toko bertransaksi tinggi.
- **Normalisasi `endDate`**: Jika `endDate` dikirim dalam format tanggal pendek `YYYY-MM-DD` (`endDate.length <= 10`), sistem otomatis menambahkan waktu akhir hari `23:59:59.999` agar seluruh log pada tanggal terakhir ikut tercakup.
- **Filter Tambahan**: `category`, `actorUserId`, serta `search` (pencarian *case-insensitive* pada `action`, `targetLabel`, `actorNameSnapshot`, `actorEmailSnapshot`).
- **Pagination**: `page` (default 1), `limit` (default 20, maks 100), urut `createdAt desc`.

### 3.3 Ekspor Laporan In-Memory (`GET /api/v1/vendors/:shopId/activity-logs/export`)

- Menerima `ActivityLogQueryDto` + query `format` (`'xlsx'` default, atau `'csv'`).
- Menerapkan jendela default 30 hari dan normalisasi `endDate` yang sama dengan kueri list (catatan: filter `search` tidak diterapkan pada `exportActivityLogs`).
- **Batas Maksimal 5.000 Baris**: Query menggunakan `take: 5000` untuk menjaga konsumsi RAM tetap aman karena file dibangun seluruhnya di memori (*zero file written to disk or MinIO*).
- **Kolom Ekspor (8 Kolom, Waktu WIB `Asia/Jakarta`)**: `Waktu (WIB)`, `Nama Pelaku`, `Email Pelaku`, `Peran`, `Kategori`, `Aksi`, `Keterangan Target`, `Alamat IP`.
- **Bypass Envelope JSON**: Controller mengembalikan `new StreamableFile(result.buffer, { type, disposition })` serta menetapkan header `Content-Type`, `Content-Disposition`, dan `Content-Length`. `ResponseInterceptor` mendeteksi instance `StreamableFile` dan langsung mengalirkan biner file tanpa membungkusnya ke envelope JSON `{ success, data }`.

### 3.4 Pemeliharaan Harian (`VendorMaintenanceScheduler`)

- **Jadwal**: `@Cron('0 30 2 * * *')` (setiap hari pukul 02:30 waktu server / WIB).
- **Distributed Lock Redis**:
  - Key: `lock:vendor:maintenance-scheduler`
  - Perintah atomik: `SET lock:vendor:maintenance-scheduler "1" EX 1800 NX` (TTL 30 menit).
  - Dilepas di blok `finally` (`DEL lock:vendor:maintenance-scheduler`) setelah pekerjaan selesai.
- **Tugas 1 — Kedaluwarsa Undangan Staf**: Menjalankan `shopStaffInvitation.updateMany` untuk mengubah seluruh undangan `PENDING` dengan `expiresAt < now` menjadi `EXPIRED`.
- **Tugas 2 — Chunked Rolling Purge**:
  - Membaca `retentionDays` dari `PLATFORM_SETTINGS_CONTRACT.getEffectiveShopLimits()` (default **180 hari** / ~6 bulan).
  - Menghitung `cutoffDate = now - retentionDays * 86.400.000 ms`.
  - Menghapus secara berulang (*loop*) dalam potongan **2.000 baris per batch** (`BATCH_SIZE = 2000`) berdasarkan `select: { id: true }`, diikuti jeda **100 ms** (`setTimeout(resolve, 100)`) antar-batch agar PostgreSQL tidak mengalami lonjakan I/O atau *autovacuum stall*.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Event audit dipancarkan tanpa `shopId` | `ShopAuditPublisher` log warning dan skip | Tidak memengaruhi HTTP | Tidak ada baris dibuat |
| Insert `shopActivityLog` gagal (DB sibuk/error) | Error ditangkap di `ShopActivityAuditListener` & di-log | Tidak memengaruhi HTTP utama | Event audit hilang (tidak ada retry queue) |
| Staf tanpa izin `report:read` mengakses `/activity-logs/export` | Diblokir `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada file dibuat |
| Permintaan ekspor menghasilkan > 5.000 log | Terpotong keras pada 5.000 baris terbaru (`take: 5000`) | `200 OK` (binary file) | Pengguna perlu mempersempit rentang `startDate`/`endDate` |
| Dua replika backend menjalankan cron pukul 02:30 bersamaan | Instance kedua mendapat `null` dari `SET ... NX` lalu skip | Tidak relevan (background job) | Tidak ada eksekusi ganda |
| Proses cron crash di tengah batch purge | Lock `lock:vendor:maintenance-scheduler` otomatis kadaluarsa dalam 1.800 detik | Tidak relevan (background job) | Batch yang sudah terhapus tetap terhapus; sisa dilanjutkan besok |

---

## 5. Concurrency & Race Conditions

- **Multi-Instance Cron Execution**: Dicegah dengan kunci terdistribusi Redis `SET lock:vendor:maintenance-scheduler "1" EX 1800 NX`. Bila operasi purge memakan waktu lebih dari 30 menit pada data yang sangat masif, TTL lock bisa habis sebelum selesai; namun karena setiap batch memilih ID dengan `createdAt < cutoffDate` dan menghapus via `id IN (...)`, tumpang tindih operasi `deleteMany` bersifat idempoten dan aman.
- **Konkurensi Write Audit vs Purge**: Karena purge hanya menyentuh baris berusia > 180 hari sedangkan insert baru memakai `createdAt = now()`, tidak terjadi tabrakan kunci baris (*row lock contention*) antara trafik produksi dan pekerjaan pembersihan.

---

## 6. Observability, Audit & Domain Events

- **Domain Events**:
  - `vendor.activity.logged` (dipancarkan oleh `ShopAuditPublisher`, dikonsumsi secara asinkron oleh `ShopActivityAuditListener`).
- **Log Operasional Penting**:
  - `[SHOP_AUDIT] shop={shopId} action={action} actor={email} target={targetType}:{targetId}` pada setiap insert audit sukses.
  - `Marked {count} expired staff invitations.` dan `Successfully purged {totalPurged} old shop activity logs.` pada `VendorMaintenanceScheduler`.
  - `Failed to persist shop activity log for action=...` sebagai sinyal alarm bila penyimpanan audit terganggu.

---

## 7. Referensi Silang

- Sumber utama event audit staf & custom role: [Alur Undangan Staf Multi-Tenant & Tata Kelola Peran Kustom](./staff-invitations-and-custom-roles.md)
- Sumber event audit profil toko: [Alur Profil Toko, Media Upload, Kurir & Penguncian Stok](./store-profile-media-and-couriers.md)
- Model Data `ShopActivityLog` & Redis Key `lock:vendor:maintenance-scheduler`: [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md) dan [Redis Keys](../10-data-model/redis-keys.md)
- Referensi API Activity Logs & Export: [Referensi API Modul Vendor](../30-api-reference/README.md)
