---
title: Integrasi Frontend B2C — Halaman Promo, Dompet Voucher & Anti-Zombie Pruning
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/voucher.dto.ts
---

# Integrasi Frontend B2C — Halaman Promo, Dompet Voucher & Anti-Zombie Pruning

Panduan ini menjelaskan kontrak integrasi halaman `/promo` dan komponen shared `VoucherSelectorModal` pada Storefront B2C, termasuk matriks 4 status kartu promo, alur *Guest Login-Redirect Auto-Claim*, timer hitung mundur multi-unit, pra-validasi kelayakan kategori via `POST /api/v1/vouchers/validate`, serta protokol **Anti-Zombie Voucher**.

---

## 1. Sumber Data & Pemisahan Katalog Publik vs Dompet Pribadi

| Kebutuhan UI | Endpoint Backend | Keterangan |
|---|---|---|
| Katalog semua voucher aktif di `/promo` | `GET /api/v1/vouchers?page=1&limit=20` | Mengembalikan voucher aktif berpaginasi (`meta.total`, `meta.totalPages`). |
| Status kepemilikan & pemakaian di `/promo` | `GET /api/v1/vouchers/my?includeUsed=true` | Mengembalikan seluruh `UserVoucher` (termasuk `isUsed: true`) agar badge *Sudah Digunakan* akurat. |
| Daftar pilihan voucher di `VoucherSelectorModal` (`/cart` & `/checkout`) | `GET /api/v1/vouchers/my` (atau `includeUsed=true` untuk seksi bawah grayed-out) | Hanya menampilkan voucher yang sudah diklaim pengguna. |
| Klaim voucher ke dompet akun | `POST /api/v1/vouchers/:id/claim` | Atomic `$transaction`, 1x klaim per akun. |
| Pra-validasi kategori & minimum belanja | `POST /api/v1/vouchers/validate` | Evaluasi *Zero-Trust* terhadap item keranjang + hierarki kategori. |

> [!WARNING] Implementation Note
> Pada `VoucherController` (`src/modules/order/controller/voucher.controller.ts`), perhatikan 2 hal penting yang sedang masuk *security/routing backlog*:
> 1. Endpoint `GET /api/v1/vouchers/my` dan `POST /api/v1/vouchers/:id/claim` memakai `OptionalJwtAuthGuard` dengan fallback `queryUserId` / `bodyUserId` / header `x-user-id`. Frontend **wajib** selalu mengirim `Authorization: Bearer <token>` (atau cookie sesi aktif) dan **tidak boleh** mengandalkan pengiriman `userId` mentah di query string agar siap saat fallback tersebut dihapus.
> 2. Di `VoucherController`, deklarasi `@Get('vouchers/:id')` berada sebelum `@Get('vouchers/my')`. Pada Fastify `find-my-way` router, rute statis `/vouchers/my` tetap diprioritaskan di atas rute parametrik `/vouchers/:id`, namun frontend wajib selalu memanggil path kanonik `/api/v1/vouchers/my` dan memverifikasi respons berupa array/list.

---

## 2. Matriks 4 Status Kartu Promo (`/promo`)

Halaman `/promo` menggabungkan hasil `GET /api/v1/vouchers` dengan `GET /api/v1/vouchers/my?includeUsed=true` untuk merender 4 kondisi kartu secara deterministik:

| Prioritas | Kondisi Evaluasi | Status Visual (Badge Kiri) | Tombol Aksi (Kanan) | Interaksi |
|---|---|---|---|---|
| **1** | `claimed?.isUsed === true` | `SUDAH DIGUNAKAN` (`slate`) | `<button disabled>Sudah Digunakan</button>` | Blokir klik & blokir auto-claim. |
| **2** | `claimed && !claimed.isUsed` | `TERSIMPAN DI AKUN` (`emerald`) | Link **`Gunakan →`** | Navigasi ke `/checkout?voucher={id}` (atau `/cart`). |
| **3** | `new Date(voucher.startsAt) > now` | `SEGERA HADIR` (`amber`) | `<button disabled>Mulai {DD MMM HH:mm} WIB</button>` | Belum dapat diklaim. |
| **4** | Default (aktif, belum diklaim, kuota tersedia) | `TERSEDIA` (`Kuota Terbatas • 1x Pakai`) | Tombol **`Klaim Kupon`** | Eksekusi klaim atau redirect login jika guest. |

---

## 3. Guest Login-Redirect & Seamless Auto-Claim

Jika pengguna yang belum login menekan tombol **"Klaim Kupon"** di halaman `/promo`, jangan tampilkan dialog error buntu. Jalankan alur **Post-Login Intent Preservation**:

```mermaid
sequenceDiagram
    autonumber
    actor Guest as "Pengunjung (Belum Login)"
    participant Promo as "Halaman /promo"
    participant Login as "Halaman /login"
    participant API as "POST /api/v1/vouchers/:id/claim"

    Guest->>Promo: "Klik Klaim Kupon (voucherId = clvch001)"
    Promo->>Guest: "Toast ramah: Silakan masuk untuk mengklaim voucher"
    Promo->>Login: "router.push('/login?redirect=/promo?claim=clvch001')"
    Guest->>Login: "Submit Login / OTP sukses"
    Login->>Promo: "router.replace('/promo?claim=clvch001')"
    Promo->>Promo: "Deteksi query ?claim=clvch001 & cek status sudah digunakan"
    Promo->>API: "POST /api/v1/vouchers/clvch001/claim (Bearer JWT)"
    API-->>Promo: "200 OK (Voucher berhasil diklaim)"
    Promo->>Promo: "Hapus query ?claim dari URL (router.replace('/promo'))"
    Promo-->>Guest: "Toast sukses + ubah kartu menjadi TERSIMPAN DI AKUN"
```

```ts
// Pola auto-claim di apps/storefront/src/app/promo/page.tsx
useEffect(() => {
  const claimId = searchParams.get('claim');
  if (!claimId || !isAuthenticated || isLoadingMyVouchers) return;

  // Hapus parameter URL segera agar tidak terpicu dua kali saat re-render
  router.replace('/promo', { scroll: false });

  const existing = myVouchers.find((v) => v.voucherId === claimId);
  if (existing?.isUsed) {
    toast.warning('Voucher ini sudah pernah Anda gunakan pada transaksi sebelumnya.');
    return;
  }
  if (existing) {
    toast.info('Voucher sudah tersimpan di akun Anda dan siap digunakan.');
    return;
  }

  handleClaimVoucher(claimId);
}, [searchParams, isAuthenticated, isLoadingMyVouchers, myVouchers]);
```

---

## 4. Tiered Multi-Unit Countdown Timer

Hindari menampilkan angka jam ribuan seperti `1730 : 41 : 03`. Pecah selisih waktu ke `expiresAt` terdekat secara modular dan sesuaikan jumlah unit berdasarkan rentang durasi:

```ts
export interface CountdownParts {
  tier: 'MONTHS' | 'DAYS' | 'HOURS';
  months: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function computeTieredCountdown(expiresAtIso: string, nowMs = Date.now()): CountdownParts {
  const diffMs = Math.max(0, new Date(expiresAtIso).getTime() - nowMs);
  const totalSeconds = Math.floor(diffMs / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600) % 24;
  const totalDays = Math.floor(totalSeconds / 86400);
  const months = Math.floor(totalDays / 30);
  const days = totalDays % 30;

  if (totalDays > 30) {
    return { tier: 'MONTHS', months, days, hours, minutes, seconds };
  }
  if (totalDays >= 1) {
    return { tier: 'DAYS', months: 0, days: totalDays, hours, minutes, seconds };
  }
  return { tier: 'HOURS', months: 0, days: 0, hours, minutes, seconds };
}
```

- **> 30 hari (`MONTHS`)**: Render 5 kotak (`BULAN`, `HARI`, `JAM`, `MENIT`, `DETIK`).
- **1–30 hari (`DAYS`)**: Render 4 kotak (`HARI`, `JAM`, `MENIT`, `DETIK`).
- **< 24 jam (`HOURS`)**: Render 3 kotak (`JAM`, `MENIT`, `DETIK`).
- Selalu tampilkan keterangan tanggal berakhir lokal di bawah timer (`Berakhir 31 Desember 2026, 23:59 WIB`).

---

## 5. Pra-Validasi Kelayakan via `POST /api/v1/vouchers/validate`

Saat pengguna memilih voucher di `VoucherSelectorModal` atau mengubah item/kuantitas di `/cart` dan `/checkout`, kirim permintaan ke `POST /api/v1/vouchers/validate` agar **Category Eligibility Engine** (termasuk pewarisan kategori induk-anak `Elektronik & Gadget` → `Laptop & Komputer`, `Smartphone`, `Audio`, dsb.) dievaluasi langsung oleh server:

```ts
// Request POST /api/v1/vouchers/validate
const validatePayload = {
  voucherId: selectedVoucher.id,
  userId: currentUser?.id,
  subtotal: selectedSubtotal,
  items: selectedCartItems.map((item) => ({
    productId: item.productId,
    price: item.price,
    quantity: item.qty,
    productName: item.name,
  })),
};
```

Respons dari `ParentOrderService.validateVoucherForCart`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "isEligible": false,
    "discountAmount": 0,
    "categoryDisplayName": "Gadget & Elektronik",
    "qualifyingSubtotal": 0,
    "shortfallAmount": 1000000,
    "message": "Voucher GADGETON50K hanya berlaku untuk produk kategori \"Gadget & Elektronik\". Produk dalam pesanan Anda tidak memenuhi syarat kategori tersebut."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:20:00.000Z",
    "path": "/api/v1/vouchers/validate",
    "requestId": "req-vch-101",
    "durationMs": 9
  }
}
```

Aturan UI berdasarkan hasil validasi:

- Jika `data.isUsed === true`: Nonaktifkan opsi, tampilkan badge **`Sudah Digunakan`**, dan hapus dari `localStorage` lokal (auto-deselect jika datang dari `/checkout?voucher={id}`).
- Jika `data.isEligible === false`: Tampilkan pesan `data.message` dan panduan nominal kekurangan (`shortfallAmount`) dalam banner amber tanpa mengizinkan kalkulasi diskon fiktif.
- Jika `data.isEligible === true`: Terapkan potongan sebesar `data.discountAmount` dan teruskan `?voucher={voucherId}` saat navigasi dari `/cart` ke `/checkout`.

> [!WARNING] Implementation Note
> `VoucherController.validateVoucher` saat ini menerima `@Body() body: any` tanpa DTO `class-validator` dan belum diproteksi `JwtAuthGuard`. Selain itu, saat `validateVoucherEligibility` gagal karena shortfall kategori di `ParentOrderService`, `catch` block mengembalikan `qualifyingSubtotal: 0` dan `shortfallAmount: Number(voucher.minPurchase)` (nilai penuh `minPurchase`, bukan selisih), sementara pesan detail kekurangan yang presisi terdapat pada field `message`. Tampilkan `data.message` sebagai teks panduan utama ke pembeli.

---

## 6. Protokol Anti-Zombie Voucher (Aturan Wajib Client)

Insiden *Zombie Voucher* terjadi ketika kupon yang sudah terpakai (`isUsed: true`) muncul kembali dari cache `localStorage` (`larisin_claimed_vouchers`) pada transaksi berikutnya. Terapkan **3 aturan mutlak** berikut di `orderService`:

1. **Reactive Pruning terhadap Server SSOT**: Setiap kali `GET /api/v1/vouchers/my?includeUsed=true` berhasil, **pangkas** `localStorage['larisin_claimed_vouchers']` agar hanya menyimpan ID voucher yang benar-benar berstatus `isUsed === false` dan belum kedaluwarsa. Dilarang keras melakukan *unconditional merge* dari `localStorage` ke hasil server.
2. **Immediate Removal on Checkout**: Begitu `POST /api/v1/orders/parent` dengan `voucherId` mengembalikan `201 Created`, segera panggil `removeClaimedVoucher(voucherId)` untuk menghapus kupon dari `localStorage`.
3. **Never Swallow `400 Bad Request` on Claim**: Pada fungsi `claimVoucher(voucherId)`, **dilarang menelan error 400** (misalnya karena kupon sudah dipakai `isUsed: true` atau kuota habis). Ekstrak pesan resmi dari `err.response?.data?.message`, tampilkan ke pengguna via Toast, dan jika pesan menunjukkan voucher sudah pernah dipakai, segera pangkas ID tersebut dari `localStorage`.

Contoh implementasi *reactive pruning* pada `orderService`:

```ts
export async function syncMyVouchers(): Promise<UserVoucherRecord[]> {
  const res = await apiClient.get('/api/v1/vouchers/my', {
    params: { includeUsed: 'true' },
  });
  const serverVouchers: UserVoucherRecord[] = res.data?.data ?? [];

  // Reactive pruning: buang seluruh ID yang sudah terpakai/hilang dari localStorage
  const validActiveIds = serverVouchers
    .filter((v) => !v.isUsed && new Date(v.voucher.expiresAt).getTime() > Date.now())
    .map((v) => v.voucherId);

  localStorage.setItem('larisin_claimed_vouchers', JSON.stringify(validActiveIds));
  return serverVouchers;
}
```

---

## 7. Referensi Terkait

- [API Vouchers & Promos](../30-api-reference/vouchers-and-promos.md)
- [Alur Voucher & Keamanan Promo](../20-business-flows/vouchers-and-promo-security.md)
- [History: Hardening Keamanan Promo & Voucher](../99-history/2026-promo-voucher-security-hardening.md)
- [ADR-0003: Platform-Funded Voucher Subsidy & SubOrder GMV SSOT](../90-decisions/ADR-0003-platform-funded-voucher-subsidy-and-suborder-gmv-ssot.md)
