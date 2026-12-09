---
title: Kontrak Optimistic Auth State, Cart Sync, Wishlist, dan Profile Avatar
module: user-module
doc_type: how-to
status: stable
owner: "@frontend-team"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/order/controller/cart.controller.ts
  - src/modules/wishlist/controller/wishlist.controller.ts
  - src/modules/wishlist/service/wishlist.service.ts
  - src/modules/wishlist/presenter/wishlist.presenter.ts
  - src/modules/media/media.controller.ts
  - src/modules/user/controller/user-media.controller.ts
  - src/modules/user/controller/profile.controller.ts
  - src/modules/user/dto/create-profile.dto.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
---

# Kontrak Optimistic Auth State, Cart Sync, Wishlist, dan Profile Avatar

Dokumen ini menetapkan pola produksi di sisi klien Storefront B2C untuk menghilangkan jeda navigasi pasca-login (*waterfall lag*), mencegah *Flash of Unauthenticated Markup (FOUM)*, menyinkronkan keranjang belanja dan wishlist secara optimis, serta mengintegrasikan unggah foto profil berstandar *Unified Stateless Media Engine*.

---

## 1. Zustand `authStore` Anti-FOUM (`partialize` dan `onRehydrateStorage`)

### Mengapa Pola Lama Menyebabkan FOUM

Jika `persist` pada Zustand hanya menyimpan `{ user }` tanpa `status` dan `isAuthenticated`, maka setiap kali pengguna memuat ulang halaman, `status` kembali ke `'unknown'` dan `isAuthenticated` kembali ke `false`. Navbar sempat berkedip menampilkan tombol *"Masuk"* selama beberapa ratus milidetik sebelum `GET /api/v1/auth/session` selesai.

### Pola Standar Produksi

Simpan tiga properti identitas optimis (`user`, `status`, `isAuthenticated`) dalam `partialize`, lalu sinkronkan ulang melalui `onRehydrateStorage`. Data ini **hanya** untuk *optimistic rendering* — sumber kebenaran sesi tetap divalidasi di latar belakang oleh `SessionGuardian` via `GET /api/v1/auth/session`.

```ts
// apps/storefront/src/store/authStore.ts
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  primaryRole: string;
  avatarUrl?: string | null;
}

export type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';

interface AuthState {
  user: SessionUser | null;
  status: AuthStatus;
  isAuthenticated: boolean;
  hasHydrated: boolean;
  setSession: (user: SessionUser) => void;
  updateAvatar: (avatarUrl: string) => void;
  resetSession: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      status: 'unknown',
      isAuthenticated: false,
      hasHydrated: false,

      setSession: (user) =>
        set({
          user,
          status: 'authenticated',
          isAuthenticated: true,
        }),

      updateAvatar: (avatarUrl) =>
        set((state) => ({
          user: state.user ? { ...state.user, avatarUrl } : null,
        })),

      resetSession: () =>
        set({
          user: null,
          status: 'anonymous',
          isAuthenticated: false,
        }),
    }),
    {
      name: 'larisin-b2c-auth',
      // Persist ketiganya agar tidak terjadi FOUM pada render awal
      partialize: (state) => ({
        user: state.user,
        status: state.status,
        isAuthenticated: state.isAuthenticated,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        state.hasHydrated = true;
        if (state.user) {
          state.status = 'authenticated';
          state.isAuthenticated = true;
        } else {
          state.status = 'anonymous';
          state.isAuthenticated = false;
        }
      },
    },
  ),
);
```

---

## 2. Eliminasi Waterfall `getMe()` Pasca-Login dan Fire-and-Forget Cart Sync

Endpoint `POST /api/v1/auth/login` dan `POST /api/v1/auth/login-otp/verify` sudah mengembalikan objek `data.user` lengkap (`id`, `name`, `email`, `primaryRole`, `avatarUrl`). Memanggil `GET /api/v1/auth/me` segera setelah login menambah latensi 300–800 ms tanpa nilai tambah.

> [!WARNING] Implementation Note
> Backend `CartController` (`src/modules/order/controller/cart.controller.ts`) menyediakan endpoint `GET /api/v1/cart`, `POST /api/v1/cart/items`, `PATCH /api/v1/cart/items/:itemId`, `DELETE /api/v1/cart/items/unavailable`, `DELETE /api/v1/cart/items/:itemId`, dan `DELETE /api/v1/cart` (cache Storefront di `localStorage` memakai key `larisin-cart`). **Tidak ada** endpoint `/api/v1/cart/merge` di monolith saat ini. Oleh karena itu, rekonsiliasi *guest cart* di frontend wajib mengirimkan item lokal ke `POST /api/v1/cart/items` menggunakan `Promise.allSettled` secara *non-blocking* (*fire-and-forget*) dan menangani kegagalan parsial (*partial failure*, misalnya stok produk habis atau varian sudah tidak aktif).

```ts
// apps/storefront/src/features/auth/lib/postLoginSync.ts
import { b2cApi } from '@larisin/api-client';
import { useAuthStore, type SessionUser } from '@/store/authStore';
import { useCartStore, type GuestCartItem } from '@/store/cartStore';
import { toast } from 'sonner';

export function finalizeLoginTransition(
  user: SessionUser,
  redirect: (path: string) => void,
  nextPath = '/',
) {
  // 1. Gunakan data.user langsung dari response login (Zero extra getMe() waterfall)
  useAuthStore.getState().setSession(user);

  // 2. Umumkan ke tab lain bahwa sesi login telah aktif
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('larisin-auth');
    channel.postMessage({ type: 'LOGIN', userId: user.id });
    channel.close();
  }

  // 3. Sinkronisasi guest cart + fetch server cart secara fire-and-forget (tidak menahan navigasi)
  void syncGuestCartInBackground();

  // 4. Navigasi instan (< 100ms) menggunakan replace agar tombol Back tidak kembali ke /login
  redirect(nextPath);
}

async function syncGuestCartInBackground(): Promise<void> {
  const cartStore = useCartStore.getState();
  const guestItems: GuestCartItem[] = cartStore.getGuestItems();

  if (guestItems.length > 0) {
    const results = await Promise.allSettled(
      guestItems.map((item) =>
        b2cApi.post(
          '/api/v1/cart/items',
          {
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
          },
          { withCredentials: true },
        ),
      ),
    );

    const failedItems: GuestCartItem[] = [];
    results.forEach((result, idx) => {
      if (result.status === 'rejected') {
        failedItems.push(guestItems[idx]);
      }
    });

    if (failedItems.length === 0) {
      cartStore.clearGuestItems();
    } else {
      // Partial-failure handling: pertahankan hanya item yang gagal untuk diinformasikan ke user
      cartStore.replaceGuestItems(failedItems);
      toast.warning(
        `${failedItems.length} produk dari keranjang tamu gagal digabungkan karena stok atau ketersediaan berubah.`,
      );
    }
  }

  // Tarik snapshot terbaru keranjang dari server di latar belakang
  await cartStore.fetchCart().catch(() => {
    // Biarkan UI tetap responsif; halaman /cart akan melakukan retry saat dibuka
  });
}
```

---

## 3. Optimistic Wishlist Toggle (`PUT` / `DELETE /api/v1/wishlist/:productId`)

Backend `WishlistController` (`src/modules/wishlist/controller/wishlist.controller.ts`) sengaja menggunakan semantik **REST Idempotent** (`PUT` untuk menambah, `DELETE` untuk menghapus) bukan endpoint toggle. Dengan cara ini, *double-click* atau *retry* setelah refresh token tidak akan pernah membalik status wishlist secara tidak sengaja.

### Kontrak Payload Backend

- **`GET /api/v1/wishlist/ids`**: Mengembalikan `{ data: string[], meta: { total: number } }` untuk menghidrasi tombol *Love* di seluruh katalog.
- **`GET /api/v1/wishlist?page=1&limit=20`**: Mengembalikan item terhidrasi (`WishlistItemView`):
  - `id: string`
  - `productId: string`
  - `wishlistedAt: string` (ISO timestamp)
  - `isAvailable: boolean` — jika `false` (produk dinonaktifkan atau dihapus penjual), UI wajib menampilkan badge *"Tidak tersedia"* dan menonaktifkan tombol tambah ke keranjang.
  - `product: ProductSummary | null`
- **`PUT /api/v1/wishlist/:productId`** dan **`DELETE /api/v1/wishlist/:productId`**: Mengembalikan `WishlistStateView`:
  - `{ productId: string, isWishlisted: boolean, wishlistedAt: string | null }`
  - Error batas kuota (500 produk): `409 Conflict` dengan `error.code = "WISHLIST_LIMIT_REACHED"`.
  - Error produk tidak tersedia: `404 Not Found` dengan `error.code = "PRODUCT_NOT_FOUND"`.

### Implementasi Optimistic Toggle dengan Rollback

```ts
// apps/storefront/src/hooks/useWishlistToggle.ts
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { b2cApi } from '@larisin/api-client';
import { toast } from 'sonner';

export interface WishlistStateView {
  productId: string;
  isWishlisted: boolean;
  wishlistedAt: string | null;
}

export function useWishlistToggle() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ productId, nextLiked }: { productId: string; nextLiked: boolean }) => {
      const res = nextLiked
        ? await b2cApi.put<{ data: WishlistStateView }>(`/api/v1/wishlist/${productId}`, undefined, {
            withCredentials: true,
          })
        : await b2cApi.delete<{ data: WishlistStateView }>(`/api/v1/wishlist/${productId}`, {
            withCredentials: true,
          });
      return res.data.data;
    },

    onMutate: async ({ productId, nextLiked }) => {
      await queryClient.cancelQueries({ queryKey: ['wishlist', 'ids'] });
      const previousIds = queryClient.getQueryData<string[]>(['wishlist', 'ids']) ?? [];

      const optimisticIds = nextLiked
        ? Array.from(new Set([...previousIds, productId]))
        : previousIds.filter((id) => id !== productId);

      queryClient.setQueryData(['wishlist', 'ids'], optimisticIds);
      return { previousIds };
    },

    onError: (err: any, _vars, context) => {
      if (context?.previousIds) {
        queryClient.setQueryData(['wishlist', 'ids'], context.previousIds);
      }
      const code = err?.response?.data?.error?.code;
      if (code === 'WISHLIST_LIMIT_REACHED') {
        toast.error('Wishlist sudah penuh (maksimal 500 produk). Hapus beberapa produk terlebih dahulu.');
      } else if (code === 'PRODUCT_NOT_FOUND') {
        toast.error('Produk sudah tidak tersedia untuk disimpan ke wishlist.');
      } else {
        toast.error('Gagal memperbarui wishlist. Silakan coba lagi.');
      }
    },

    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['wishlist'] });
    },
  });
}
```

---

## 4. Kontrak Unggah dan Rendering Profile Avatar

Unggah avatar menggunakan arsitektur **Decoupled Uploads (Unified Stateless Media Engine)**: biner gambar diunggah terlebih dahulu ke endpoint media, lalu URL storage sah disimpan ke profil pengguna via `PATCH /api/v1/profile/me`.

### A. Endpoint dan Kebijakan Backend

| Langkah | Endpoint | Aturan Verifikasi Backend |
|---|---|---|
| 1. Unggah Biner (Kanonik) | `POST /api/v1/media/upload/profile-avatar` (`201 Created`) | `JwtAuthGuard`, maksimal **5 MB**, dimensi maksimal **4096×4096 px**, MIME `image/jpeg`, `image/png`, `image/webp` tervalidasi **magic-bytes**, rate limit **15 req/menit/user**. |
| 1b. Alias Legacy | `POST /api/v1/users/:userId/media/avatar` | `JwtAuthGuard`, validasi ketat anti-IDOR (`userId === jwt.sub`), policy & rate limit identik. Gunakan endpoint kanonik untuk kode baru. |
| 2. Simpan Profil | `PATCH /api/v1/profile/me` (`200 OK`) | Body `{ "profileImage": "<url>" }` tervalidasi decorator `@IsSafeStorageUrl()` (`CreateProfileDto` / `UpdateProfileDto`). Menolak UUID mentah atau skema berbahaya (`javascript:`, `data:`). |

Response kanonik dari `POST /api/v1/media/upload/profile-avatar`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "9a7d2f11-4c2b-41a0-a111-112233445566",
    "url": "https://cdn.larisin.id/users/usr_buyer_001/avatar/avatar.webp",
    "public_url": "https://cdn.larisin.id/users/usr_buyer_001/avatar/avatar.webp",
    "originalName": "avatar.webp",
    "mimeType": "image/webp",
    "size": 48210,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:05:00.000Z",
    "path": "/api/v1/media/upload/profile-avatar",
    "requestId": "req_01JDEF",
    "durationMs": 142
  }
}
```

### B. Aturan Wajib Frontend untuk Avatar

1. **Crop-First Modal 1:1**: Potong gambar menjadi rasio 1:1 dan kompresi di sisi klien **sebelum** menembak API upload agar tidak meninggalkan file yatim (*orphan object*) di Object Storage.
2. **Single-Flight Lock dan Orphan-Safe Retry**:
   - Gunakan lock `isUploadingRef` agar klik ganda tidak memicu dua unggahan biner bersamaan.
   - Simpan `pendingAvatarUrl` di state sesaat setelah `POST /api/v1/media/upload/profile-avatar` berhasil. Jika `PATCH /api/v1/profile/me` gagal (misal koneksi terputus sementara), tombol **"Coba Simpan Lagi"** hanya mengulang `PATCH /api/v1/profile/me` menggunakan `pendingAvatarUrl` tanpa mengunggah ulang biner.
   - Setelah `PATCH` sukses, panggil `URL.revokeObjectURL(...)`, reset `pendingAvatarUrl`, dan perbarui `useAuthStore.getState().updateAvatar(url)`.
3. **Resolusi URL (`resolveImageUrl`) dan Inline SVG Fallback (`DEFAULT_AVATAR_SVG`)**:
   - Path absolut (`https://...`, `http://127.0.0.1:9000/...`) digunakan apa adanya; path relatif (`/files/...`, `/storage/...`, `/uploads/...`) diprefiks dengan Base URL API (`NEXT_PUBLIC_API_URL` / `APP_API_URL`).
   - Wajib menggunakan inline data URI `DEFAULT_AVATAR_SVG` sebagai fallback error — **dilarang** merujuk layanan eksternal (`placehold.co`, `unsplash.com`) sebagai fallback produksi.
   - Cek properti DOM `node.complete && node.naturalWidth > 0` pada ref `<img>` untuk menghindari *hydration race condition*.
4. **Larangan Keras Axios Blob Fetch untuk Aset Publik**:
   - **DILARANG** memanggil `b2cApi.get(avatarUrl, { responseType: 'blob' })` atau `b2bApi.get(url, { responseType: 'blob' })`. Klien Axios menyertakan `withCredentials: true`, sehingga permintaan XHR ke MinIO/CDN publik akan diblokir CORS browser. Selalu render via tag native `<img src={resolveImageUrl(avatarUrl)} />` atau tautan `<a href={url} target="_blank" rel="noopener noreferrer">`.

```tsx
// apps/storefront/src/hooks/useAvatarUpload.ts
import { useRef, useState } from 'react';
import { b2cApi } from '@larisin/api-client';
import { useAuthStore } from '@/store/authStore';

export function useAvatarUpload() {
  const singleFlightRef = useRef(false);
  const [isBusy, setIsBusy] = useState(false);
  const [pendingAvatarUrl, setPendingAvatarUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const persistProfileImage = async (avatarUrl: string) => {
    await b2cApi.patch(
      '/api/v1/profile/me',
      { profileImage: avatarUrl },
      { withCredentials: true },
    );
    useAuthStore.getState().updateAvatar(avatarUrl);
    setPendingAvatarUrl(null);
  };

  const uploadCroppedAvatar = async (croppedBlob: Blob) => {
    if (singleFlightRef.current) return;
    if (croppedBlob.size > 5 * 1024 * 1024) {
      setError('Ukuran foto profil maksimal 5 MB.');
      return;
    }

    singleFlightRef.current = true;
    setIsBusy(true);
    setError(null);

    try {
      let uploadedUrl = pendingAvatarUrl;

      // Tahap 1: Upload biner hanya jika belum memiliki pendingAvatarUrl (orphan-safe)
      if (!uploadedUrl) {
        const formData = new FormData();
        formData.append('file', croppedBlob, 'avatar.webp');

        const uploadRes = await b2cApi.post('/api/v1/media/upload/profile-avatar', formData, {
          withCredentials: true,
        });
        const payload = uploadRes.data?.data;
        uploadedUrl = payload?.url || payload?.public_url;
        if (!uploadedUrl) {
          throw new Error('Server tidak mengembalikan URL foto profil yang valid.');
        }
        setPendingAvatarUrl(uploadedUrl);
      }

      // Tahap 2: Simpan URL tervalidasi ke profil
      await persistProfileImage(uploadedUrl);
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || 'Gagal memperbarui foto profil.');
    } finally {
      singleFlightRef.current = false;
      setIsBusy(false);
    }
  };

  const retrySaveProfileOnly = async () => {
    if (!pendingAvatarUrl || singleFlightRef.current) return;
    singleFlightRef.current = true;
    setIsBusy(true);
    setError(null);
    try {
      await persistProfileImage(pendingAvatarUrl);
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Gagal menyimpan foto profil. Coba lagi.');
    } finally {
      singleFlightRef.current = false;
      setIsBusy(false);
    }
  };

  return {
    uploadCroppedAvatar,
    retrySaveProfileOnly,
    canRetrySaveOnly: Boolean(pendingAvatarUrl),
    isBusy,
    error,
  };
}
```

---

## Dokumen Terkait

- [Alur Bisnis Profil dan Avatar](../20-business-flows/profile-and-avatar.md)
- [Referensi API Profil dan Media](../30-api-reference/profile-and-media.md)
- [Referensi API Wishlist](../30-api-reference/wishlist.md)
- [Siklus Hidup Token dan Refresh Queue](./token-lifecycle-and-refresh-queue.md)
