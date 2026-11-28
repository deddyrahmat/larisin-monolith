---
title: "ADR-0003: Penggantian gRPC dengan In-Process Contract Interface (IUserContract dan IAuthContract)"
module: user-module
doc_type: adr
status: accepted
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/contract/user.contract.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/auth/contract/auth.contract.ts
  - src/modules/auth/contract/auth-contract.impl.ts
  - src/modules/auth/auth.module.ts
  - src/modules/user/user.module.ts
---

# ADR-0003: Penggantian gRPC dengan In-Process Contract Interface (`IUserContract` dan `IAuthContract`)

## Context and Problem Statement

Pada arsitektur polyrepo microservices sebelumnya, komunikasi sinkron lintas domain (misalnya `OrderModule` memvalidasi pengguna dan mengambil alamat pengiriman default, atau `VendorModule` memeriksa peran staf toko dan menerbitkan peran tenant) dilakukan melalui koneksi TCP gRPC pada port `50051` dengan serialisasi Protocol Buffers (`.proto`).

Setelah seluruh layanan dikonsolidasikan ke dalam **Larisin Modular Monolith** (satu proses NestJS/Fastify), mempertahankan gRPC loopback TCP menimbulkan overhead serialisasi, manajemen port internal, dan beban perawatan file `.proto` yang tidak lagi relevan. Namun, membiarkan modul lain mengimpor `UserPrismaService` secara langsung akan merusak batasan *Database-per-Module* (`larisin_users`).

---

## Decision Drivers

- **Latensi inter-modul sub-milidetik**: Pemanggilan antar-modul harus berjalan langsung di memori tanpa overhead TCP loopback maupun Protobuf.
- **Menjaga batasan Clean Architecture & Database-per-Module**: Modul lain (Order, Vendor, Chat, Payment, Wishlist) dilarang mengakses `UserPrismaService` atau tabel `larisin_users` secara langsung.
- **Type-safety penuh di TypeScript**: Kontrak antar-modul diverifikasi saat kompilasi (`tsc`) tanpa codegen eksternal.
- **Kesiapan ekstraksi di masa depan**: Jika suatu saat `UserModule` perlu diekstrak kembali ke service terpisah, hanya implementasi provider (`UserContractImpl` / `AuthContractImpl`) yang diganti menjadi klien HTTP/gRPC tanpa mengubah modul pemanggil.

---

## Considered Options

- **Opsi 1**: Mempertahankan server gRPC internal pada `localhost:50051`.
- **Opsi 2**: Mengekspor `UserPrismaService` agar modul lain melakukan query database `larisin_users` secara langsung.
- **Opsi 3**: Mendefinisikan kontrak antarmuka TypeScript **`IUserContract`** (`USER_CONTRACT`) dan **`IAuthContract`** (`AUTH_CONTRACT`) yang diinjeksi melalui NestJS Dependency Injection.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 (In-Process Contract Interfaces `IUserContract` dan `IAuthContract`)**.

### Ringkasan Kontrak Terdaftar di Kode Berjalan

1. **`IUserContract`** (`USER_CONTRACT`, `src/modules/user/contract/user.contract.ts` — **20 method**):
   - *User & Alamat*: `getUserById`, `getUserByEmail`, `getUserDefaultAddress`, `validateUser`, `getUser`, `checkEmailExists`, `countUsers`.
   - *Otorisasi & Portal Policy*: `getUserRole`, `validateUserPermissions`, `isPlatformAdminOrStaff`.
   - *Manajemen Peran Tenant & Staf*: `assignUserRoleToTenant`, `assignTenantRole`, `hasTenantRole`, `revokeTenantRole`, `getTenantCustomRoles`, `createTenantCustomRole`, `updateTenantCustomRole`, `deleteTenantCustomRole`, `validateTenantRole`, `createStaffUser`.
2. **`IAuthContract`** (`AUTH_CONTRACT`, `src/modules/auth/contract/auth.contract.ts` — **5 method**):
   - `issueTokens(claims, app)`
   - `verifyAccessToken(token, app)`
   - `revokeUserSessions(userId)`
   - `isAccountLocked(email)`
   - `registerCustomer(dto, meta)`

### Positive Consequences

- **Lonjakan performa inter-modul**: Latensi turun dari ~3–5 ms (serialisasi Protobuf + TCP loopback) menjadi ~0.01 ms (*in-memory method invocation*).
- **Zero Protobuf build tooling**: Menghapus seluruh skrip kompilasi `.proto`, sinkronisasi stub, dan konflik port lokal `50051`.
- **Isolasi skema database tetap utuh**: Seluruh akses ke `larisin_users` tetap terenkapsulasi di dalam `UserModule` dan `AuthModule`.
- **Pengujian unit sangat mudah**: Modul pemanggil cukup menyediakan *mock* sederhana terhadap token `USER_CONTRACT` atau `AUTH_CONTRACT`.

### Negative Consequences

- **Compile-time module coupling**: Perubahan tanda tangan (*signature*) method pada `IUserContract` atau `IAuthContract` berdampak langsung pada seluruh modul pemanggil di satu repositori dan dapat memicu ketergantungan sirkular (`forwardRef`) bila arah dependensi tidak dijaga ketat.
- **Shared process blast radius**: Karena semua modul berbagi satu proses Node.js, exception tidak tertangani atau *memory leak* di satu modul dapat memengaruhi ketersediaan modul User/Auth.
- **Tidak ada isolasi penskalaan independen per modul**: Modul User tidak dapat di-scale secara terpisah dari modul Order/Product tanpa ekstraksi proses terlebih dahulu.

---

## Pros and Cons of the Options

### Opsi 1: Mempertahankan gRPC Loopback TCP

- **Baik, karena** batas jaringan antar-modul sudah menyerupai deployment microservices.
- **Buruk, karena** menambah latensi jaringan buatan, konsumsi memori untuk server gRPC tambahan, serta beban pemeliharaan `.proto` di tengah monolit tunggal.

### Opsi 2: Akses Langsung `UserPrismaService` dari Modul Lain

- **Baik, karena** paling sedikit boilerplate saat menulis fitur baru.
- **Buruk, karena** menghancurkan batas domain (*spaghetti coupling*); perubahan kecil pada skema tabel `users` atau `user_roles` akan mematahkan query di seluruh modul lain.

### Opsi 3: In-Process Contract Interface via NestJS DI (Dipilih)

- **Baik, karena** menggabungkan kecepatan pemanggilan memori dengan disiplin kontrak Clean Architecture dan kemudahan *mocking*.
- **Buruk, karena** tetap menuntut disiplin *code review* agar modul lain tidak mengimpor service internal secara langsung dan tidak menciptakan siklus `forwardRef` berlebihan.
