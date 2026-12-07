---
title: Kontrak UI/UX Dual-Option Login Storefront B2C
module: user-module
doc_type: how-to
status: stable
owner: "@frontend-team"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/brute-force-protection.service.ts
  - src/modules/auth/dto/login.dto.ts
  - src/modules/auth/dto/otp.dto.ts
  - src/modules/notification/service/otp.service.ts
  - src/core/exceptions/error-codes.ts
---

# Kontrak UI/UX Dual-Option Login Storefront B2C

Dokumen ini mendefinisikan kontrak integrasi antarmuka, *state machine* interaksi pengguna, integrasi *Trusted Device*, dan pemetaan kode error backend ke komponen UI (*UI Feedback*) untuk halaman masuk Storefront B2C (`apps/storefront`).

---

## 1. Filosofi Desain dan Standar Aksesibilitas

Pembeli di marketplace memiliki dua pola kebiasaan saat masuk ke akun: sebagian lebih nyaman mengetik kombinasi email dan kata sandi, sementara sebagian lain memilih masuk cepat tanpa kata sandi (*passwordless*) menggunakan 6 digit kode OTP via email. Untuk melayani keduanya tanpa menambah beban kognitif (*zero cognitive load*), halaman login menyediakan **Dual-Mode Switcher** dengan aturan wajib berikut:

- **Preservasi Email Lintas Mode**: Nilai input `email` disimpan pada *parent state* halaman login (bukan di dalam masing-masing form anak), sehingga saat pengguna berpindah antara mode **Kata Sandi** ↔ **Kode OTP**, alamat email yang sudah diketik tidak hilang.
- **Target Sentuh Mobile (WCAG 2.1 AA)**: Seluruh tombol utama, tab *switcher*, kotak digit OTP, dan checkbox *Trusted Device* wajib memiliki ukuran target sentuh minimal **48×48 px** (`min-h-12 min-w-12`) serta rasio kontras teks ≥ 4.5:1.
- **Feedback Aksesibel**: Error formulir wajib menggunakan `aria-live="polite"` dan `aria-invalid="true"`, serta memindahkan fokus ke elemen error pertama saat validasi gagal.

---

## 2. State Machine Halaman Login

Komponen login Storefront B2C mengelola enam status tampilan utama, termasuk tantangan **2FA Wajib untuk Akun Privileged** (`PRIVILEGED_2FA_REQUIRED`) ketika akun Merchant atau Admin mencoba masuk dari perangkat yang belum tepercaya saat `ENFORCE_PRIVILEGED_2FA=true`:

```mermaid
stateDiagram-v2
    [*] --> PASSWORD_MODE: Default view

    PASSWORD_MODE --> OTP_REQUEST_MODE: Klik "Masuk dengan Kode OTP" (email dipertahankan)
    PASSWORD_MODE --> PASSWORD_MODE: 401 UNAUTHORIZED (tampilkan sisa percobaan)
    PASSWORD_MODE --> PRIVILEGED_2FA_VERIFY: 200 OK dengan data.requiresOtp === true
    PASSWORD_MODE --> ACCOUNT_LOCKED_VIEW: 403 ACCOUNT_LOCKED_OUT (5x gagal, 15 menit)
    PASSWORD_MODE --> [*]: 200 OK dengan data.requiresOtp === false

    OTP_REQUEST_MODE --> PASSWORD_MODE: Klik "Masuk dengan Kata Sandi" (email dipertahankan)
    OTP_REQUEST_MODE --> OTP_VERIFY_MODE: 200 OK (OTP terkirim, timer 60s aktif)
    OTP_REQUEST_MODE --> PASSWORD_MODE: 400 PRIVILEGED_2FA_REQUIRED (paksa alih ke Password + banner)
    OTP_REQUEST_MODE --> OTP_LOCKED_VIEW: 403 OTP_LOCKED (lockout 15 menit)

    PRIVILEGED_2FA_VERIFY --> PRIVILEGED_2FA_VERIFY: 400 OTP_INVALID_CODE atau Resend (cooldown 60s)
    PRIVILEGED_2FA_VERIFY --> OTP_LOCKED_VIEW: 400 OTP_MAX_ATTEMPTS_EXCEEDED atau 403 OTP_LOCKED
    PRIVILEGED_2FA_VERIFY --> [*]: 200 OK dari verify-login-otp (sesi terbit)

    OTP_VERIFY_MODE --> OTP_VERIFY_MODE: 400 OTP_INVALID_CODE atau Resend (cooldown 60s)
    OTP_VERIFY_MODE --> OTP_REQUEST_MODE: Klik "Ubah Email"
    OTP_VERIFY_MODE --> PASSWORD_MODE: Klik "Ganti ke Kata Sandi"
    OTP_VERIFY_MODE --> OTP_LOCKED_VIEW: 400 OTP_MAX_ATTEMPTS_EXCEEDED atau 403 OTP_LOCKED
    OTP_VERIFY_MODE --> [*]: 200 OK dari verify-login-otp (sesi terbit)

    ACCOUNT_LOCKED_VIEW --> PASSWORD_MODE: Countdown remainingSeconds berakhir
    OTP_LOCKED_VIEW --> PASSWORD_MODE: Countdown remainingSeconds berakhir
```

### Penjelasan Alur `PRIVILEGED_2FA_REQUIRED`

Ada dua titik di backend tempat kebijakan 2FA untuk akun berhak istimewa (`VENDOR_OWNER`, `VENDOR_STAFF`, `SUPER_ADMIN`, `ADMIN`) ditegakkan saat `ENFORCE_PRIVILEGED_2FA=true`:

1. **Saat pengguna mencoba login passwordless (`POST /api/v1/auth/login-otp/request`)**:
   - `OtpAuthService.requestLoginOtp()` menolak permintaan dengan HTTP `400 Bad Request` dan `error.code = "PRIVILEGED_2FA_REQUIRED"`.
   - **Reaksi UI**: Otomatis alihkan tab ke `PASSWORD_MODE` (dengan email tetap terisi), fokuskan kursor ke input kata sandi, dan tampilkan banner info: *"Akun Merchant/Admin wajib masuk menggunakan Kata Sandi terlebih dahulu sebelum verifikasi 2FA."*
2. **Saat pengguna berhasil memasukkan kata sandi (`POST /api/v1/auth/login`) dari perangkat asing**:
   - `PasswordAuthService.authenticate()` memverifikasi kata sandi, mendeteksi tidak ada *Trusted Device* valid, mengirim kode `LOGIN_2FA` ke email, lalu mengembalikan HTTP `200 OK` dengan `data: { email, requiresOtp: true }` (tanpa menulis cookie sesi terlebih dahulu).
   - **Reaksi UI**: Transisikan layar ke `PRIVILEGED_2FA_VERIFY` (menggunakan komponen 6-box OTP yang sama) dan tampilkan opsi *"Percayai perangkat ini selama 30 hari"* (`trustDevice: true`) sebelum mengirim verifikasi ke `POST /api/v1/auth/login-otp/verify`.

---

## 3. Kontrak Endpoint dan Integrasi Trusted Device

Seluruh pemanggilan autentikasi dari Storefront B2C wajib menyertakan `withCredentials: true` dan header `x-client-app: b2c-storefront`.

### A. Login dengan Kata Sandi (`POST /api/v1/auth/login`)

Frontend mengirimkan header `x-device-id` (UUID stabil per browser yang disimpan di `localStorage`) bersama payload `LoginDto`:

```ts
// Helper untuk membaca/membuat deviceId stabil di browser
export function getOrCreateDeviceId(): string {
  const KEY = 'larisin_device_id';
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
  }
  return id;
}

export function getReadableDeviceName(): string {
  const ua = navigator.userAgent;
  const browser = ua.includes('Edg')
    ? 'Edge'
    : ua.includes('Chrome')
      ? 'Chrome'
      : ua.includes('Firefox')
        ? 'Firefox'
        : ua.includes('Safari')
          ? 'Safari'
          : 'Browser';
  const os = ua.includes('Windows')
    ? 'Windows'
    : ua.includes('Mac OS')
      ? 'macOS'
      : ua.includes('Android')
        ? 'Android'
        : ua.includes('iPhone') || ua.includes('iPad')
          ? 'iOS'
          : 'Linux';
  return `${browser} on ${os}`;
}
```

Contoh payload request `POST /api/v1/auth/login`:

```json
{
  "email": "budi@example.com",
  "password": "Password123!",
  "trustDevice": true,
  "deviceName": "Chrome on Windows"
}
```

Header wajib:

```text
x-client-app: b2c-storefront
x-device-id: 550e8400-e29b-41d4-a716-446655440000
```

> [!NOTE] Cara Kerja Cookie `trusted_device` di Web
> Saat `trustDevice: true` dikirim dari klien web (baik di `POST /api/v1/auth/login` maupun `POST /api/v1/auth/login-otp/verify`), backend otomatis menulis cookie HttpOnly `trusted_device` berisi `${deviceId}:${rawToken}` dengan masa berlaku 30 hari (`Path=/`, `SameSite=Lax`). Pada login berikutnya, browser otomatis mengirim cookie tersebut sehingga `AuthController` mengekstrak `deviceId` dan `trustedDeviceToken` tanpa JavaScript perlu membaca token mentah. Jangan pernah menyimpan `trustedDeviceToken` di `localStorage` untuk aplikasi web.

Contoh response sukses langsung (`200 OK`, envelope standar dari `ResponseInterceptor`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login berhasil",
  "data": {
    "requiresOtp": false,
    "user": {
      "id": "usr_buyer_001",
      "name": "Budi Santoso",
      "role": "CUSTOMER",
      "avatarUrl": "https://cdn.larisin.id/users/usr_buyer_001/avatar/photo.webp",
      "sub": "usr_buyer_001",
      "email": "budi@example.com",
      "primaryRole": "CUSTOMER",
      "global_permissions": [],
      "tenant_permissions": {}
    },
    "trustedDevice": {
      "deviceId": "550e8400-e29b-41d4-a716-446655440000",
      "deviceName": "Chrome on Windows"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:00:00.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req_01JABC",
    "durationMs": 48
  }
}
```

### B. Login dengan Kode OTP (`login-otp/request`, `login-otp/verify`, `login-otp/resend`)

1. **Minta Kode OTP**: `POST /api/v1/auth/login-otp/request` (alias: `/api/v1/auth/request-login-otp`)
   - Request: `{ "email": "budi@example.com", "channel": "EMAIL" }`
   - Response `200 OK`: `data: { email, maskedEmail: "bu***i@example.com", requiresOtp: true }`
2. **Verifikasi Kode OTP**: `POST /api/v1/auth/login-otp/verify` (alias: `/api/v1/auth/verify-login-otp`)
   - Request: `{ "email": "budi@example.com", "otp": "482190", "trustDevice": true, "deviceName": "Chrome on Windows" }`
   - Response `200 OK`: Menulis cookie `lrs_b2c_at`, `lrs_b2c_rt`, `lrs_b2c_sid` (plus `trusted_device` bila `trustDevice: true`) dan mengembalikan `data.user` lengkap.
3. **Kirim Ulang Kode OTP**: `POST /api/v1/auth/login-otp/resend` (alias: `/api/v1/auth/resend-login-otp`)
   - Request: `{ "email": "budi@example.com", "channel": "EMAIL" }`
   - Response `200 OK`: `data: { email, maskedEmail }`

---

## 4. Pemetaan Kode Error Backend ke Tampilan UI

Seluruh kode error pada tabel berikut diverifikasi langsung dari `src/core/exceptions/error-codes.ts` dan handler service terkait. Jangan pernah memetakan kode fiktif berawalan `AUTH_*` atau status `423` yang tidak dikeluarkan backend.

| `error.code` (Kanonik) | HTTP Status | `error.details` dari Backend | Elemen UI Sasaran | Pesan & Aksi Remediasi UI |
|---|:---:|---|---|---|
| `UNAUTHORIZED` | `401` | `{ remainingAttempts?: number }` | Inline error bawah input kata sandi | *"Email atau kata sandi salah. Sisa kesempatan mencoba: {remainingAttempts} kali."* + tautan *"Lupa kata sandi?"*. |
| `USER_NOT_FOUND` | `400` | `undefined` | Inline error bawah input email (mode OTP) | *"Alamat email belum terdaftar. Ingin membuat akun baru?"* + tombol menuju `/register?email={email}`. |
| `PRIVILEGED_2FA_REQUIRED` | `400` | `undefined` | Banner info + auto-switch ke `PASSWORD_MODE` | *"Akun Merchant/Admin wajib masuk menggunakan Kata Sandi dan 2FA."* Alihkan tab otomatis dengan email tetap terisi. |
| `OTP_INVALID_CODE` | `400` | `{ remainingAttempts: number }` | 6-box OTP (efek getar + border merah) | *"Kode OTP tidak sesuai. Sisa kesempatan: {remainingAttempts} kali."* Kosongkan 6 box dan kembalikan fokus ke box pertama. |
| `OTP_EXPIRED_OR_NOT_FOUND` | `400` | `undefined` | 6-box OTP + sorot tombol Kirim Ulang | *"Kode OTP sudah kedaluwarsa (berlaku 5 menit). Silakan minta kode baru."* Aktifkan tombol Kirim Ulang. |
| `OTP_MAX_ATTEMPTS_EXCEEDED` | `400` | `{ remainingAttempts: 0, lockoutSeconds: 900 }` | Transisi ke `OTP_LOCKED_VIEW` | *"Batas maksimal 5 percobaan OTP terlampaui. Coba lagi dalam 15 menit."* Mulai hitung mundur dari `lockoutSeconds`. |
| `OTP_COOLDOWN_ACTIVE` | `400` | `{ remainingSeconds: number }` | Tombol Kirim Ulang & countdown timer | *"Mohon tunggu {remainingSeconds} detik sebelum meminta kode OTP baru."* Sinkronkan timer langsung ke `remainingSeconds`. |
| `OTP_HOURLY_LIMIT_EXCEEDED` | `400` | `{ remainingSeconds: number }` | Alert banner di atas form OTP | *"Batas 5 permintaan OTP per jam telah tercapai. Gunakan Kata Sandi atau coba lagi nanti."* |
| `ACCOUNT_LOCKED_OUT` | `403` | `{ remainingSeconds: number, lockoutMinutes: number }` | Transisi ke `ACCOUNT_LOCKED_VIEW` | *"Terlalu banyak percobaan login gagal. Akun dibatasi sementara selama {lockoutMinutes} menit."* Kunci form hingga timer habis. |
| `OTP_LOCKED` | `403` | `{ remainingSeconds: number }` | Transisi ke `OTP_LOCKED_VIEW` | *"Verifikasi OTP dibatasi sementara demi keamanan. Coba lagi dalam {mm:ss}."* Sinkronkan timer ke `remainingSeconds`. |
| `RATE_LIMIT_EXCEEDED` | `429` | `{ retryAfterSeconds: number, tier: string }` + header `Retry-After` | Toast / Banner Peringatan Global | *"Terlalu banyak permintaan. Silakan coba lagi dalam {retryAfterSeconds} detik."* **Wajib set `retryable = false`** di API client agar TanStack Query / interceptor tidak memicu *retry storm*. |

---

## 5. Implementasi Komponen 6-Box OTP dan Preservasi Email

### A. Parent Container Login (Preservasi Email Lintas Mode)

```tsx
'use client';

import React, { useState } from 'react';
import { AuthMethodSwitcher, type AuthMode } from './AuthMethodSwitcher';
import { PasswordLoginForm } from './PasswordLoginForm';
import { OtpRequestForm } from './OtpRequestForm';
import { OtpVerifyForm } from './OtpVerifyForm';

type LoginView =
  | 'PASSWORD_MODE'
  | 'OTP_REQUEST_MODE'
  | 'OTP_VERIFY_MODE'
  | 'PRIVILEGED_2FA_VERIFY'
  | 'LOCKED_VIEW';

export function B2cLoginContainer() {
  // Single source of truth untuk email agar tidak hilang saat user switch Password <-> OTP
  const [email, setEmail] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [view, setView] = useState<LoginView>('PASSWORD_MODE');
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(60);
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(0);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const activeMode: AuthMode = view === 'PASSWORD_MODE' ? 'password' : 'otp';

  const handleModeSwitch = (mode: AuthMode) => {
    setBannerMessage(null);
    setView(mode === 'password' ? 'PASSWORD_MODE' : 'OTP_REQUEST_MODE');
  };

  return (
    <section aria-label="Formulir Masuk Larisin" className="w-full max-w-md mx-auto">
      {(view === 'PASSWORD_MODE' || view === 'OTP_REQUEST_MODE') && (
        <AuthMethodSwitcher currentMode={activeMode} onModeChange={handleModeSwitch} />
      )}

      {bannerMessage && (
        <div
          role="alert"
          aria-live="polite"
          className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          {bannerMessage}
        </div>
      )}

      {view === 'PASSWORD_MODE' && (
        <PasswordLoginForm
          email={email}
          onEmailChange={setEmail}
          onRequirePrivileged2fa={(targetEmail) => {
            setEmail(targetEmail);
            setMaskedEmail(targetEmail);
            setCooldownSeconds(60);
            setView('PRIVILEGED_2FA_VERIFY');
          }}
          onAccountLocked={(remainingSeconds) => {
            setLockoutSeconds(remainingSeconds);
            setView('LOCKED_VIEW');
          }}
        />
      )}

      {view === 'OTP_REQUEST_MODE' && (
        <OtpRequestForm
          email={email}
          onEmailChange={setEmail}
          onOtpSent={(masked, remaining = 60) => {
            setMaskedEmail(masked);
            setCooldownSeconds(remaining);
            setView('OTP_VERIFY_MODE');
          }}
          onPrivileged2faRequired={(msg) => {
            setBannerMessage(msg);
            setView('PASSWORD_MODE');
          }}
          onOtpLocked={(remainingSeconds) => {
            setLockoutSeconds(remainingSeconds);
            setView('LOCKED_VIEW');
          }}
        />
      )}

      {(view === 'OTP_VERIFY_MODE' || view === 'PRIVILEGED_2FA_VERIFY') && (
        <OtpVerifyForm
          email={email}
          maskedEmail={maskedEmail || email}
          initialCooldownSeconds={cooldownSeconds}
          isPrivileged2fa={view === 'PRIVILEGED_2FA_VERIFY'}
          onBack={() =>
            setView(view === 'PRIVILEGED_2FA_VERIFY' ? 'PASSWORD_MODE' : 'OTP_REQUEST_MODE')
          }
          onOtpLocked={(remainingSeconds) => {
            setLockoutSeconds(remainingSeconds);
            setView('LOCKED_VIEW');
          }}
        />
      )}

      {view === 'LOCKED_VIEW' && (
        <div role="alert" aria-live="assertive" className="rounded-xl bg-red-50 p-5 text-center">
          <p className="font-semibold text-red-800">Akun Dibatasi Sementara</p>
          <p className="mt-1 text-sm text-red-700">
            Coba lagi dalam {Math.ceil(lockoutSeconds / 60)} menit ({lockoutSeconds} detik).
          </p>
        </div>
      )}
    </section>
  );
}
```

### B. Segmented 6-Box OTP (`OtpVerifyForm.tsx`) dengan Sinkronisasi `remainingSeconds` dan `trustDevice`

```tsx
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { getOrCreateDeviceId, getReadableDeviceName } from '@/lib/device-fingerprint';
import { b2cApi } from '@larisin/api-client';

interface OtpVerifyFormProps {
  email: string;
  maskedEmail: string;
  initialCooldownSeconds: number;
  isPrivileged2fa: boolean;
  onBack: () => void;
  onOtpLocked: (remainingSeconds: number) => void;
  onSuccess?: (user: unknown) => void;
}

export function OtpVerifyForm({
  email,
  maskedEmail,
  initialCooldownSeconds,
  isPrivileged2fa,
  onBack,
  onOtpLocked,
  onSuccess,
}: OtpVerifyFormProps) {
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [cooldown, setCooldown] = useState<number>(initialCooldownSeconds);
  const [trustDevice, setTrustDevice] = useState<boolean>(isPrivileged2fa);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    setCooldown(initialCooldownSeconds);
  }, [initialCooldownSeconds]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timerId = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [cooldown]);

  const submitOtp = async (otpCode: string) => {
    if (isSubmitting || otpCode.length !== 6) return;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const res = await b2cApi.post(
        '/api/v1/auth/login-otp/verify',
        {
          email,
          otp: otpCode,
          trustDevice,
          deviceName: trustDevice ? getReadableDeviceName() : undefined,
        },
        {
          withCredentials: true,
          headers: {
            'x-client-app': 'b2c-storefront',
            'x-device-id': getOrCreateDeviceId(),
          },
        },
      );
      onSuccess?.(res.data.data.user);
    } catch (err: any) {
      const code = err?.response?.data?.error?.code;
      const details = err?.response?.data?.error?.details;
      const message = err?.response?.data?.message || 'Verifikasi OTP gagal.';

      if (code === 'OTP_LOCKED') {
        onOtpLocked(Number(details?.remainingSeconds ?? 900));
        return;
      }
      if (code === 'OTP_MAX_ATTEMPTS_EXCEEDED') {
        onOtpLocked(Number(details?.lockoutSeconds ?? 900));
        return;
      }
      if (code === 'OTP_COOLDOWN_ACTIVE' && details?.remainingSeconds) {
        setCooldown(Number(details.remainingSeconds));
      }

      setErrorMessage(message);
      setDigits(['', '', '', '', '', '']);
      inputRefs.current[0]?.focus();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDigitChange = (index: number, rawValue: string) => {
    const clean = rawValue.replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[index] = clean;
    setDigits(next);

    if (clean && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
    if (next.every((d) => d.length === 1)) {
      void submitOtp(next.join(''));
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (pasted.length === 6) {
      const next = pasted.split('');
      setDigits(next);
      inputRefs.current[5]?.focus();
      void submitOtp(pasted);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || isSubmitting) return;
    setErrorMessage(null);
    try {
      await b2cApi.post(
        '/api/v1/auth/login-otp/resend',
        { email, channel: 'EMAIL' },
        { withCredentials: true, headers: { 'x-client-app': 'b2c-storefront' } },
      );
      setCooldown(60);
    } catch (err: any) {
      const code = err?.response?.data?.error?.code;
      const details = err?.response?.data?.error?.details;
      if (code === 'OTP_COOLDOWN_ACTIVE' && details?.remainingSeconds) {
        // Sinkronkan countdown persis dengan sisa TTL Redis backend
        setCooldown(Number(details.remainingSeconds));
      } else if (code === 'OTP_LOCKED') {
        onOtpLocked(Number(details?.remainingSeconds ?? 900));
        return;
      }
      setErrorMessage(err?.response?.data?.message || 'Gagal mengirim ulang OTP.');
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-center text-sm text-slate-600">
        {isPrivileged2fa
          ? 'Verifikasi 2FA wajib untuk akun Merchant/Admin. '
          : 'Masukkan 6 digit kode OTP yang dikirim ke '}
        <strong className="text-slate-900">{maskedEmail}</strong>
      </p>

      <div
        className="flex justify-center gap-2"
        onPaste={handlePaste}
        role="group"
        aria-label="Input 6 digit kode OTP"
      >
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              inputRefs.current[index] = el;
            }}
            type="text"
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            maxLength={1}
            value={digit}
            aria-label={`Digit OTP ke-${index + 1}`}
            aria-invalid={Boolean(errorMessage)}
            disabled={isSubmitting}
            autoFocus={index === 0}
            onChange={(e) => handleDigitChange(index, e.target.value)}
            onKeyDown={(e) => handleKeyDown(index, e)}
            className="min-h-12 min-w-12 h-14 w-12 rounded-xl border-2 border-slate-300 text-center text-xl font-bold focus:border-blue-600 focus:outline-none"
          />
        ))}
      </div>

      {errorMessage && (
        <p role="alert" aria-live="polite" className="text-center text-sm font-medium text-red-600">
          {errorMessage}
        </p>
      )}

      <label className="flex min-h-12 cursor-pointer items-center gap-3 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={trustDevice}
          onChange={(e) => setTrustDevice(e.target.checked)}
          className="h-5 w-5 rounded border-slate-300"
        />
        <span>Percayai perangkat ini selama 30 hari (lewati 2FA di perangkat ini)</span>
      </label>

      <button
        type="button"
        disabled={digits.some((d) => !d) || isSubmitting}
        onClick={() => void submitOtp(digits.join(''))}
        className="min-h-12 w-full rounded-xl bg-blue-600 px-4 py-3 font-semibold text-white disabled:opacity-50"
      >
        {isSubmitting ? 'Memverifikasi...' : 'Verifikasi & Masuk'}
      </button>

      <div className="flex items-center justify-between text-sm">
        <button
          type="button"
          onClick={onBack}
          className="min-h-12 px-2 text-slate-600 hover:text-slate-900"
        >
          ← Kembali
        </button>

        {cooldown > 0 ? (
          <span aria-live="polite" className="text-slate-500">
            Kirim ulang dalam <strong className="text-blue-600">{cooldown}s</strong>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void handleResend()}
            className="min-h-12 px-2 font-semibold text-blue-600 hover:underline"
          >
            Kirim Ulang Kode
          </button>
        )}
      </div>
    </div>
  );
}
```

---

## 6. Registrasi Otomatis, Pemulihan Kata Sandi, dan Security Center

### Registrasi Seamless

- Respons registrasi sukses dengan `autoLoggedIn: true` menulis state user dari `data.user` dan melanjutkan ke redirect tervalidasi. Web memakai cookie HttpOnly; token mentah tidak disimpan di browser state atau localStorage.
- Jika OTP registrasi diaktifkan server-side, verifikasi sukses juga dapat mengembalikan `autoLoggedIn: true`; UI hanya menetapkan sesi bila flag dan profil user tersedia.

### Reset Password Tanpa Token di URL

- Setelah OTP reset diverifikasi, simpan `resetToken` dan email secara ephemeral di `sessionStorage` dengan TTL 10 menit (`resetSessionStorage.ts`).
- Jika token diterima melalui fallback hash, konsumsi dari `#token=...`, simpan ke `sessionStorage`, lalu bersihkan fragment dari address bar.
- Jangan menaruh token reset pada query string. Pra-validasi memakai `POST /api/v1/auth/reset-password/verify` dengan JSON body `{ token }`; eksekusi reset juga mengirim token dalam body `POST /api/v1/auth/reset-password`.
- Setelah reset berhasil, bersihkan reset session dan auth state, broadcast logout, lalu minta pengguna login kembali.

### Security Center

- Rute `/account/security` mengelompokkan perangkat tepercaya, riwayat audit keamanan, dan logout semua sesi menggunakan hooks/service terpisah.
- Aksi revocation yang berisiko meminta konfirmasi melalui dialog aksesibel; jangan memakai `window.confirm()`.
- Setelah password berubah atau sesi dicabut, bersihkan state lokal dan ikuti redirect login yang ditetapkan flow.

---

## 7. Kriteria Penerimaan (Acceptance Criteria)

- Tab *switcher* Kata Sandi ↔ Kode OTP mempertahankan isian email yang sudah diketik tanpa reset.
- Respons `200 OK` dengan `requiresOtp: true` pada `POST /api/v1/auth/login` otomatis membuka layar 2FA tanpa menulis sesi prematur.
- Respons `400 PRIVILEGED_2FA_REQUIRED` pada `POST /api/v1/auth/login-otp/request` mengalihkan pengguna ke tab Kata Sandi secara otomatis.
- Input 6-box OTP mendukung tempel (*paste*) 6 digit sekaligus, *auto-advance*, navigasi `Backspace`, dan sinkronisasi countdown tepat ke `error.details.remainingSeconds`.
- Respons `429 RATE_LIMIT_EXCEEDED` menandai `retryable = false` dan menonaktifkan aksi sesuai `retryAfterSeconds` / header `Retry-After`.
- Seluruh elemen interaktif memenuhi ukuran target sentuh WCAG 2.1 AA minimal 48×48 px.

---

## Dokumen Terkait

- [Alur Bisnis Login Password dan OTP](../20-business-flows/login-password-and-otp.md)
- [Alur Bisnis Trusted Device](../20-business-flows/trusted-device.md)
- [Referensi API Auth](../30-api-reference/auth.md)
- [Katalog Error Codes](../30-api-reference/error-codes.md)
- [Siklus Hidup Token dan Refresh Queue](./token-lifecycle-and-refresh-queue.md)
