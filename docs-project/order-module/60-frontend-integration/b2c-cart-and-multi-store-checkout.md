---
title: Integrasi Frontend B2C — Keranjang Belanja & Multi-Store Checkout
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/cart.controller.ts
  - src/modules/order/controller/shipping.controller.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/internal-shipping.service.ts
  - src/modules/order/dto/cart.dto.ts
  - src/modules/order/dto/shipping.dto.ts
  - src/modules/order/dto/order.dto.ts
---

# Integrasi Frontend B2C — Keranjang Belanja & Multi-Store Checkout

Panduan ini menjadi kontrak teknis resmi bagi engineer frontend **Storefront B2C** (`b2c-workspace/apps/storefront`) untuk mengintegrasikan keranjang belanja multi-toko (*Force-Login Cart*), pengelompokan paket per toko (*Single Shipment Package per Merchant*), kalkulasi ongkir multi-toko, pembuatan `ParentOrder` + N `SubOrder`, serta pembayaran **Midtrans Snap In-Page Drop-in**.

---

## 1. Arsitektur Lapisan Frontend B2C (Separation of Concerns)

Agar antarmuka belanja mudah dipelihara oleh developer junior maupun senior, pisahkan tanggung jawab menjadi tiga lapisan tegas:

```text
[ View / Presentational Layer ]
  ├── components/checkout/StoreShipmentCard.tsx   -> Kartu 1 paket fisik per toko + 1 pilihan kurir
  ├── components/checkout/ShippingOptions.tsx     -> Container loop N toko
  ├── components/checkout/AddressSelector.tsx     -> Pemilihan alamat tujuan (User Module)
  └── components/checkout/OrderSummary.tsx        -> Ringkasan subtotal, ongkir, diskon voucher, total

[ State & Domain Orchestration Layer ]
  ├── store/authStore.ts                          -> Session auth (optimistic rehydration)
  ├── store/cartStore.ts                          -> Force-login guard, getGroupedItems(), totalWeight
  └── app/checkout/page.tsx                       -> Orkestrasi submit order + double-click lock + Midtrans Snap

[ Network / API Client Layer ]
  ├── services/cartService.ts                     -> GET/POST/PATCH/DELETE /api/v1/cart/*
  ├── services/shippingService.ts                 -> POST /api/v1/shipping/options
  ├── services/orderService.ts                    -> POST /api/v1/orders/parent
  └── services/paymentService.ts                  -> POST /api/v1/payments/charge
```

---

## 2. Kebijakan Force-Login Cart & Siklus Sesi Keranjang

Larisin **tidak mendukung Guest Cart**. Setiap endpoint keranjang di `CartController` (`/api/v1/cart`, `/api/v1/cart/items`, `/api/v1/cart/items/:itemId`) dilindungi oleh `JwtAuthGuard`.

### 2.1 Aturan Penyimpanan & Guard Autentikasi

| Layer | Storage | Key | Aturan Wajib |
|---|---|---|---|
| Auth State (`authStore`) | `sessionStorage` | `gadgeton-auth` | Persist `user`, `status`, dan `isAuthenticated` (mencegah *Flash of Unauthenticated UI*). |
| Cart State (`cartStore`) | `localStorage` | `gadgeton-cart` | Cache lokal untuk render cepat; **wajib** di-override oleh DB saat login dan di-wipe saat logout. |
| Canonical Cart Data | PostgreSQL (`larisin_orders`) | Tabel `Cart` & `CartItem` | *Single Source of Truth*; tetap tersimpan di server saat pembeli logout. |

Helper terpusat `isUserAuthenticated()` di `cartStore.ts` wajib memeriksa kondisi optimis agar klik **"+ Keranjang"** segera setelah login tidak pernah gagal akibat jeda hidrasi:

```ts
// apps/storefront/src/store/cartStore.ts
import { useAuthStore } from './authStore';

export function isUserAuthenticated(): boolean {
  const { status, isAuthenticated, user } = useAuthStore.getState();
  return status === 'authenticated' || isAuthenticated || Boolean(user?.id);
}
```

### 2.2 Non-Blocking `fetchCart()` Pasca-Login

Setelah `POST /api/v1/auth/login` atau verifikasi OTP berhasil, **jangan** memblokir transisi halaman dengan `await fetchCart()` maupun panggilan redundan `authService.getMe()`. Lakukan pola *fire-and-forget*:

```ts
// apps/storefront/src/app/login/page.tsx
const loginRes = await authService.login(email, password, { trustDevice });
useAuthStore.getState().setSession(loginRes.data.user);

// Non-blocking: sinkronkan keranjang dari PostgreSQL di latar belakang
useCartStore
  .getState()
  .fetchCart()
  .catch(() => {
    // Akan di-retry otomatis saat Navbar mount atau user membuka /cart
  });

router.replace(redirectUrl || '/');
```

Saat pengguna menekan tombol **"+ Keranjang"** pada halaman produk:

1. Periksa `isUserAuthenticated()`. Jika `false`, arahkan langsung ke `/login?redirect=/product/{slug}` (Force Login).
2. Jika `true`, lakukan *optimistic update* ke `cartStore`, lalu kirim `POST /api/v1/cart/items` dengan payload `CreateCartItemDto` seperti contoh di bawah.
3. Jika API mengembalikan error (misalnya `400 Bad Request` karena stok habis atau `401 Unauthorized`), lakukan rollback state lokal dan tampilkan pesan error dari `error.message` envelope backend.

```json
{
  "productId": "prod_macbook_pro_14",
  "shopId": "shop_gadget_official_01",
  "quantity": 1,
  "price": 28999000,
  "variantId": "var_space_black_512",
  "variantName": "Space Black / 512GB"
}
```

### 2.3 Aturan Wajib `clearCart()` di Semua 3 Titik Logout

> [!CAUTION] Pencegahan Shared-Device Privacy Leak
> Apabila salah satu tombol logout tidak memanggil `useCartStore.getState().clearCart()`, isi keranjang akun A yang tersimpan di `localStorage` (`gadgeton-cart`) akan terlihat oleh akun B di perangkat bersama sebelum `fetchCart()` selesai.

Setiap exit point logout **wajib** mengeksekusi ketiga langkah berikut secara berurutan:

```ts
const handleLogout = async () => {
  try {
    await authService.logout(); // 1. Revoke refresh token / session di server
  } catch (err) {
    console.error('Logout request failed', err);
  } finally {
    useAuthStore.getState().clearAuth(); // 2. Hapus auth state dari sessionStorage
    useCartStore.getState().clearCart(); // 3. Hapus cart lokal dari localStorage (DB tetap aman)
  }
};
```

Pastikan handler di atas terpasang konsisten pada seluruh **3 titik logout** di Storefront B2C:

1. `Navbar.tsx` — menu dropdown profil di desktop.
2. `MobileMenu.tsx` — drawer navigasi samping di perangkat mobile.
3. `account/layout.tsx` — tombol **"Keluar"** pada sidebar halaman `/account`.

---

## 3. Pengelompokan Paket per Toko (`getGroupedItems` & `StoreShipmentCard`)

Larisin mengadopsi model **Single Shipment Package per Merchant (1 Paket Fisik per Toko)**. Seluruh item yang dipilih dari `shopId` yang sama digabung menjadi 1 kartu pengiriman dengan 1 pemilih kurir dan 1 akumulasi berat paket.

### 3.1 Agregasi Berat Gabungan (Default 300g per Item)

Apabila katalog produk tidak memiliki berat eksplisit atau bernilai `<= 0`, baik frontend maupun backend (`ParentOrderService.createParentOrder`) menggunakan **default `300` gram per unit** (dan fallback `1000` gram jika total berat toko bernilai `0`):

```ts
// apps/storefront/src/store/cartStore.ts
export interface CartItem {
  id: string;
  productId: string;
  variantId?: string;
  variantName?: string;
  shopId: string;
  shopName: string;
  name: string;
  imageUrl: string;
  price: number;
  qty: number;
  maxQty: number;
  selected: boolean;
  weight?: number; // gram per unit; default 300g jika kosong/0
}

export interface CartGroup {
  shopId: string;
  shopName: string;
  totalWeight: number; // total gram = sum(qty * (weight > 0 ? weight : 300))
  subtotal: number;
  items: CartItem[];
}

export function getGroupedItems(items: CartItem[]): CartGroup[] {
  const groups = new Map<string, CartGroup>();

  for (const item of items.filter((i) => i.selected)) {
    if (!groups.has(item.shopId)) {
      groups.set(item.shopId, {
        shopId: item.shopId,
        shopName: item.shopName || 'Toko Mitra Larisin',
        totalWeight: 0,
        subtotal: 0,
        items: [],
      });
    }

    const group = groups.get(item.shopId)!;
    const unitWeight = item.weight && item.weight > 0 ? item.weight : 300;
    group.items.push(item);
    group.totalWeight += item.qty * unitWeight;
    group.subtotal += item.price * item.qty;
  }

  return Array.from(groups.values());
}
```

### 3.2 Kontrak Komponen `StoreShipmentCard`

Setiap grup di array `CartGroup[]` dirender menjadi satu komponen `StoreShipmentCard`:

- Menampilkan nama toko (`shopName`), badge berat gabungan dalam kilogram (`(totalWeight / 1000).toFixed(2) kg`), dan jumlah barang.
- Menampilkan daftar item (`productName`, `qty × price`, subtotal item) dalam satu kotak pengiriman.
- Menampilkan **1 grup radio kurir** (`name="shipping_method_${shopId}"`) yang datanya diisi dari `POST /api/v1/shipping/options`.

---

## 4. Kalkulasi Ongkir Multi-Toko & Pembuatan `ParentOrder`

### 4.1 Memuat Opsi Kurir (`POST /api/v1/shipping/options`)

Setiap kali alamat tujuan berubah atau daftar toko terpilih berubah, kirim satu permintaan agregat untuk seluruh toko sekaligus:

```ts
// Request ke POST /api/v1/shipping/options
const shippingOptionsPayload = {
  destinationCityId: selectedAddress.cityCode || '501',
  shops: groupedItems.map((group) => ({
    shopId: group.shopId,
    weight: group.totalWeight || 1000,
    // originCityId bersifat opsional; jika kosong backend mencari via VENDOR_CONTRACT (fallback '501')
  })),
};
```

Respons sukses (`200 OK`) dibungkus oleh `ResponseInterceptor`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "shopId": "shop_gadget_official_01",
      "totalWeight": 1500,
      "options": [
        {
          "courier": "jne",
          "description": "Jalur Nugraha Ekakurir (JNE)",
          "services": [
            {
              "service": "REG",
              "cost": 22000,
              "etd": "2-3",
              "note": "Layanan Reguler"
            }
          ]
        }
      ]
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:15:00.000Z",
    "path": "/api/v1/shipping/options",
    "requestId": "req-91a82bc",
    "durationMs": 14
  }
}
```

> [!WARNING] Implementation Note
> Saat ini `ShippingController.getShippingOptions` hanya melakukan loop 3 kurir (`jne`, `pos`, `tiki`) terhadap `InternalShippingService` (mock deterministik 7 provinsi, 10 kota) — meskipun `ShippingSelectionDto.courierName` pada checkout menerima `jne | pos | tiki | jnt | sicepat | anteraja | standard`. Pastikan frontend memetakan field `courier` (lowercase seperti `'jne'`, `'pos'`, `'tiki'`) ke `selectedShipping[].courierName`, bukan kode layanan seperti `'REG'` atau `'YES'`.

### 4.2 Submit Multi-Vendor Checkout (`POST /api/v1/orders/parent`)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as "Pembeli (B2C)"
    participant Page as "Checkout Page (React)"
    participant OrderAPI as "POST /api/v1/orders/parent"
    participant PayAPI as "POST /api/v1/payments/charge"
    participant Snap as "Midtrans Snap JS"

    Buyer->>Page: "Klik Bayar Sekarang"
    Page->>Page: "Aktifkan submissionLockRef (cegah double-click)"
    Page->>OrderAPI: "CreateParentOrderDto + Bearer JWT"
    OrderAPI-->>Page: "201 Created (ParentOrder + N SubOrders)"
    Page->>Page: "Hapus voucher terpakai dari localStorage jika ada"
    Page->>PayAPI: "Charge Payment (parentOrderId, totalAmount)"
    PayAPI-->>Page: "{ snapToken, redirectUrl }"
    Page->>Snap: "await waitForSnap(1500)"
    alt "Snap Ready & snapToken tersedia"
        Page->>Snap: "window.snap.pay(snapToken, callbacks)"
    else "Ad-blocker / Timeout > 1.5s"
        Page->>Page: "window.location.href = redirectUrl (same-tab)"
    end
```

Contoh payload `CreateParentOrderDto` sesuai `src/modules/order/dto/order.dto.ts`:

```json
{
  "customerName": "Budi Santoso",
  "customerEmail": "budi@example.com",
  "shippingAddressId": "addr_cuid_01",
  "shippingAddressStreet": "Jl. Sudirman No. 45",
  "shippingAddressCity": "Jakarta Selatan",
  "shippingAddressCityCode": "501",
  "shippingAddressProvince": "DKI Jakarta",
  "shippingAddressPostalCode": "12190",
  "shippingAddressPhone": "081234567890",
  "voucherId": "vch_gadgeton50k",
  "items": [
    {
      "productId": "prod_macbook_pro_14",
      "shopId": "shop_gadget_official_01",
      "productName": "MacBook Pro 14 M3",
      "productImage": "https://cdn.larisin.id/products/mbp14.webp",
      "quantity": 1,
      "price": 28999000,
      "weight": 1400
    }
  ],
  "selectedShipping": [
    {
      "shopId": "shop_gadget_official_01",
      "courierName": "jne",
      "shippingCost": 22000,
      "estimate": "2-3 hari"
    }
  ]
}
```

---

## 5. Proteksi Double-Click Client-Side & Midtrans Snap In-Page Drop-in

> [!WARNING] Implementation Note
> Endpoint `POST /api/v1/orders/parent` saat ini **belum memproses atau menegakkan header `Idempotency-Key`** di sisi backend dan **belum melakukan cek stok sinkron** sebelum transaksi `ParentOrder` ditulis ke PostgreSQL (pengurangan stok terjadi asinkron lewat event `parent_order.created`). Selain itu, rate limit `transactional_write` berlaku **30 request/menit**. Oleh karena itu, frontend **wajib** menerapkan `useRef` submission lock + disable tombol submit agar double-click tidak menciptakan dua `ParentOrder` kembar.

Gunakan static import `waitForSnap` (hindari dynamic import saat klik agar tidak memicu `ChunkLoadError`) dengan batas tunggu **1500 ms** dan fallback **same-tab redirect** (bukan `window.open` agar tidak diblokir *popup blocker*):

```tsx
// apps/storefront/src/app/checkout/page.tsx
import { useRef, useState } from 'react';
import { waitForSnap } from '../../utils/midtrans';

const submitLockRef = useRef(false);
const [isSubmitting, setIsSubmitting] = useState(false);

const handleCheckoutAndPay = async () => {
  // 1. Synchronous ref lock mencegah double-click / double-submit
  if (submitLockRef.current || isSubmitting) return;
  submitLockRef.current = true;
  setIsSubmitting(true);

  try {
    // 2. Buat ParentOrder + N SubOrder (harga & diskon diverifikasi ulang di server)
    const orderRes = await orderService.createParentOrder(payload);
    const parentOrder = orderRes.data;

    // 3. Bersihkan voucher terpakai & muat ulang cart lokal
    if (payload.voucherId) {
      orderService.removeClaimedVoucher(payload.voucherId);
    }

    // 4. Inisiasi pembayaran ke PaymentModule (menggunakan totalAmount dari server)
    const paymentRes = await paymentService.chargePayment({
      orderId: parentOrder.id,
      amount: Number(parentOrder.totalAmount),
      customerName: parentOrder.customerName,
      customerEmail: parentOrder.customerEmail,
    });
    const { snapToken, redirectUrl } = paymentRes.data;

    // 5. Buka Midtrans Snap In-Page Drop-in (tunggu maksimal 1.5 detik)
    const isSnapReady = await waitForSnap(1500);
    if (isSnapReady && window.snap && snapToken) {
      setIsSubmitting(false);
      window.snap.pay(snapToken, {
        onSuccess: () => {
          window.location.href = '/account/orders';
        },
        onPending: () => {
          window.location.href = `/checkout/waiting?orderId=${parentOrder.id}`;
        },
        onError: () => {
          window.location.href = `/checkout/waiting?orderId=${parentOrder.id}`;
        },
        onClose: () => {
          window.location.href = `/checkout/waiting?orderId=${parentOrder.id}`;
        },
      });
      return;
    }

    // 6. Same-tab fallback jika Snap gagal dimuat atau diblokir Ad-Blocker
    window.location.href = redirectUrl || `/checkout/waiting?orderId=${parentOrder.id}`;
  } catch (err: any) {
    toast.error(err?.message || 'Gagal memproses checkout');
    submitLockRef.current = false;
    setIsSubmitting(false);
  }
};
```

---

## 6. Checklist Verifikasi QA Frontend

- [ ] Guest mengklik **"+ Keranjang"** diarahkan ke `/login?redirect=...` tanpa menulis apa pun ke `gadgeton-cart`.
- [ ] Login berhasil langsung berpindah halaman (< 100 ms) dan keranjang tersinkron di latar belakang.
- [ ] Logout dari `Navbar`, `MobileMenu`, dan `/account` ketiganya mengosongkan `localStorage['gadgeton-cart']`.
- [ ] 3 produk dari toko yang sama hanya menampilkan **1 `StoreShipmentCard`** dengan total berat akumulatif.
- [ ] Mengklik **"Bayar Sekarang"** 2 kali cepat hanya mengirim 1 permintaan `POST /api/v1/orders/parent`.
- [ ] Saat script Snap diblokir DevTools/Ad-Blocker, browser otomatis berpindah di tab yang sama ke `redirectUrl`.

---

## 7. Referensi Terkait

- [API Cart & Shipping](../30-api-reference/cart-and-shipping.md)
- [API Orders, Checkout & Buyer](../30-api-reference/orders-checkout-and-buyer.md)
- [Alur Multi-Store Split Checkout](../20-business-flows/multi-store-split-checkout.md)
- [ADR-0001: Multi-Vendor Parent/SubOrder Split & Snapshots](../90-decisions/ADR-0001-multi-vendor-parent-suborder-split-and-snapshots.md)
- [ADR-0004: Force-Login Cart & Zero-Pollution Seeding](../90-decisions/ADR-0004-force-login-cart-and-zero-pollution-seeding.md)
