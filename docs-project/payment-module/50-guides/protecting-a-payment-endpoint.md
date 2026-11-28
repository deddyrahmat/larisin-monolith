---
title: Panduan Melindungi Endpoint & WebSocket Payment Module
module: payment-module
doc_type: guide
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/ws/ws-ack.ts
  - src/modules/auth/session/socket-auth.service.ts
---

# Panduan Melindungi Endpoint & WebSocket Payment Module

Saat menambahkan endpoint HTTP atau event WebSocket baru di `PaymentModule`, Anda **wajib** memilih pola proteksi yang tepat sesuai aktornya. Salah memilih guard dapat membuka celah IDOR (pembeli melihat VA/kartu orang lain), eskalasi hak akses (vendor memicu refund), atau mematikan webhook Midtrans karena terkena *rate limit*.

Dokumen ini menyediakan **4 resep TypeScript siap pakai** yang 100% selaras dengan pola kode di `src/modules/payment/`.

## 1. Resep 1: Buyer Ownership Guard (Endpoint Pembeli Anti-IDOR)

Gunakan pola ini untuk endpoint `/api/v1/payments/*` yang diakses oleh pembeli (`CUSTOMER`). Aturan emasnya:

1. Pasang `@UseGuards(JwtAuthGuard)`.
2. **Selalu timpa `userId`** dengan `request.user.id` — jangan pernah percaya `dto.userId` atau query `?userId=` dari klien.
3. Untuk operasi baca berdasarkan `orderId`, teruskan `request.user.id` dan flag `this.canReadAllPayments(request.user)` ke service agar hanya pemilik transaksi atau staf berizin `payment:read` yang boleh mengakses.

```ts
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { isSuperAdminRole } from '../../../core/auth/portal-policy.js';
import { PaymentService } from '../service/payment.service.js';
import { CreatePaymentDto } from '../dto/payment.dto.js';

@Controller('payments')
export class PaymentExampleController {
  constructor(private readonly paymentService: PaymentService) {}

  private canReadAllPayments(user: any): boolean {
    if (!user) return false;
    const role = user.primaryRole || user.role || '';
    if (isSuperAdminRole(role)) return true;
    const perms: string[] = Array.isArray(user.global_permissions)
      ? user.global_permissions
      : [];
    return perms.includes('payment:read');
  }

  // 1. Mutasi milik pembeli: WAJIB overwrite userId dari JWT
  @Post('custom-action')
  @UseGuards(JwtAuthGuard)
  async triggerBuyerAction(
    @Request() request: any,
    @Body() dto: CreatePaymentDto,
  ) {
    return this.paymentService.createPayment({
      ...dto,
      userId: request.user.id, // Anti-spoofing: abaikan dto.userId
    });
  }

  // 2. Baca detail pembayaran: cek kepemilikan + izinkan admin payment:read
  @Get(':orderId/receipt')
  @UseGuards(JwtAuthGuard)
  async getPaymentReceipt(
    @Request() request: any,
    @Param('orderId') orderId: string,
  ) {
    const payment = await this.paymentService.getPaymentByOrderId(
      orderId,
      request.user.id,
      this.canReadAllPayments(request.user),
    );
    return {
      orderId: payment.orderId,
      amount: payment.amount,
      status: payment.status,
      paidAt: payment.paidAt,
    };
  }
}
```

> [!TIP] Kapan Memakai `canAccessOrderPayment` vs `getPaymentByOrderId`?
> - Gunakan `getPaymentByOrderId(orderId, userId, allowAdminRead)` ketika baris `Payment` **wajib sudah ada** (melempar `404 PAYMENT_NOT_FOUND` jika belum ada, dan `403 FORBIDDEN` jika bukan pemilik).
> - Gunakan `canAccessOrderPayment(orderId, userId, isAdmin)` ketika klien boleh mengakses sebelum baris `Payment` dibuat (misalnya halaman *checkout waiting room* WebSocket), karena fungsi ini memiliki fallback ke `ORDER_CONTRACT.getOrderById(orderId)`.

## 2. Resep 2: Admin RBAC & Strict Portal Segregation

Gunakan pola ini untuk seluruh endpoint Admin Panel di bawah `AdminPaymentController` (`/api/v1/admin/payments/*`) atau endpoint sensitif lintas pengguna:

1. Pasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` di level class controller.
2. Pasang `@RequirePermissions({ action: 'payment:read' })` untuk operasi baca/inquire, atau `@RequirePermissions({ action: 'payment:refund' })` untuk aksi mutasi finansial (refund/reconcile).
3. **Jangan** memakai `isTenantSpecific: true` pada rute admin platform, dan **jangan** memakai `payment:manage` yang belum di-seed di `seed-user.ts`.
4. Karena rute berada di bawah `/payments`, semua endpoint `POST`/`PUT`/`PATCH`/`DELETE` otomatis masuk tier `transactional_write` (`30 req/menit`) di `ApiRateLimitGuard`.

```ts
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { PaymentService } from '../service/payment.service.js';
import { ReconcilePaymentDto } from '../dto/admin-payment-query.dto.js';

@Controller('admin/payments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminPaymentExampleController {
  constructor(private readonly paymentService: PaymentService) {}

  // Read-only global: cukup payment:read
  @RequirePermissions({ action: 'payment:read' })
  @Get(':orderId/inquire')
  inquireGateway(@Param('orderId') orderId: string) {
    return this.paymentService.inquireGatewayStatusForAdmin(orderId);
  }

  // Mutasi finansial: wajib payment:refund + sertakan aktor req.user untuk audit trail
  @RequirePermissions({ action: 'payment:refund' })
  @Post(':orderId/reconcile')
  reconcilePayment(
    @Param('orderId') orderId: string,
    @Body() body: ReconcilePaymentDto,
    @Req() req: any,
  ) {
    return this.paymentService.reconcilePaymentForAdmin(
      orderId,
      req.user,
      body.notes,
    );
  }
}
```

## 3. Resep 3: Public Webhook dengan SHA-512 `timingSafeEqual` & `@SkipRateLimit()`

Endpoint webhook **tidak boleh** menggunakan `JwtAuthGuard` (Midtrans tidak punya JWT user), dan **wajib** memakai `@SkipRateLimit()` agar lonjakan notifikasi transaksi dari IP Midtrans tidak terkena `429 Too Many Requests`.

Sebagai gantinya, pertahanan utama adalah **verifikasi kriptografis konstan (`crypto.timingSafeEqual`)** sebelum menyentuh database:

```ts
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Request,
} from '@nestjs/common';
import { SkipRateLimit } from '../../../core/security/api-rate-limit.guard.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';
import { PaymentService } from '../service/payment.service.js';

@Controller('payments')
export class PaymentWebhookExampleController {
  constructor(private readonly paymentService: PaymentService) {}

  // 1. Reachability Probe (WAJIB dideklarasikan SEBELUM rute dinamis @Get(':orderId')!)
  @SkipRateLimit()
  @Get('webhook/iris')
  @HttpCode(HttpStatus.OK)
  getIrisWebhookHealth() {
    return { status: 'ok', provider: 'midtrans-iris' };
  }

  // 2. Callback Webhook dengan Raw-Body SHA-512 Verification (Fail-Closed)
  @SkipRateLimit()
  @Post('webhook/iris')
  @HttpCode(HttpStatus.OK)
  handleIrisWebhook(
    @Headers('iris-signature') irisSignature: string,
    @Headers('signature-key') signatureKey: string,
    @Headers('x-iris-signature') xIrisSignature: string,
    @Request() request: any,
    @Body() payload: Record<string, any>,
  ) {
    const signature = irisSignature || signatureKey || xIrisSignature || '';

    // Gunakan request.rawBody (diaktifkan via { rawBody: true } di src/main.ts)
    const isValid = this.paymentService.verifyIrisWebhookSignature(
      signature,
      payload,
      request?.rawBody,
    );

    // Fail-closed: JANGAN menambahkan bypass NODE_ENV pada endpoint baru!
    if (!isValid) {
      throw new UnauthorizedAppException('Invalid Iris Signature');
    }

    return this.paymentService.handleIrisWebhookCallback(payload);
  }
}
```

> [!IMPORTANT] Urutan Deklarasi Route di NestJS / Fastify
> Rute statis seperti `@Get('methods')`, `@Get('webhook')`, dan `@Get('webhook/iris')` **WAJIB** diletakkan **di atas** `@Get(':orderId')`. Jika diletakkan di bawah `:orderId`, Fastify akan mengira string `"webhook"` sebagai parameter `orderId` dan meminta JWT!

## 4. Resep 4: WebSocket Gateway Aman (`SocketAuthService` + `WsAck` + Shared Namespace `/`)

`PaymentGateway` berbagi namespace default `/` dan path `/socket.io/` bersama `ChatGateway` melalui `SocketIoAdapter`. Oleh karena itu, setiap handler WebSocket baru wajib mematuhi 4 aturan ketat:

1. **Jangan pasang `cors: { origin: true }`** pada `@WebSocketGateway` agar `SocketIoAdapter` menegakkan *strict allowlist* `CORS_ORIGINS` di produksi (lihat backlog P1 di [Kontrol Keamanan](../40-security/security-controls.md)).
2. **Jangan pernah memanggil `socket.disconnect(true)` pada koneksi yang tidak membawa konteks payment** di `handleConnection()`, karena itu akan memutus koneksi `ChatGateway`!
3. **Selalu autentikasi melalui `SocketAuthService.authenticate(socket.handshake)`** (memvalidasi JWT, `typ === 'access'`, dan `aud` per `clientApp`).
4. **Selalu kembalikan envelope standar `WsAck<T>` (`wsOk` / `wsFail`)** untuk semua event `@SubscribeMessage(...)`.

```ts
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
} from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import {
  SocketAuthService,
  type SocketPrincipal,
} from '../../auth/session/socket-auth.service.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import { wsFail, wsOk, type WsAck } from '../../../core/ws/ws-ack.js';
import { PaymentService } from '../service/payment.service.js';

export class PaymentWsHandlerRecipe {
  constructor(
    private readonly socketAuthService: SocketAuthService,
    private readonly paymentService: PaymentService,
  ) {}

  private async resolvePrincipal(socket: Socket): Promise<SocketPrincipal | null> {
    if (socket.data?.user?.userId) {
      return socket.data.user as SocketPrincipal;
    }
    try {
      const principal = await this.socketAuthService.authenticate(socket.handshake);
      socket.data.user = principal;
      return principal;
    } catch {
      return null;
    }
  }

  @SubscribeMessage('subscribeToPaymentRefund')
  async handleSubscribeToRefund(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { orderId?: string },
  ): Promise<WsAck<{ orderId: string }>> {
    const orderId = data?.orderId?.trim();
    if (!orderId) {
      return wsFail('VALIDATION_ERROR', 'orderId wajib diisi');
    }

    const principal = await this.resolvePrincipal(socket);
    if (!principal?.userId) {
      return wsFail('UNAUTHORIZED', 'Autentikasi diperlukan');
    }

    const isAdmin = isPlatformAdminOrStaff(principal.role);
    const allowed = await this.paymentService.canAccessOrderPayment(
      orderId,
      principal.userId,
      isAdmin,
    );
    if (!allowed) {
      return wsFail('FORBIDDEN', 'Anda tidak memiliki akses ke pesanan ini');
    }

    await socket.join(`order:${orderId}`);
    return wsOk({ orderId });
  }
}
```

## 5. Checklist Review PR Keamanan Endpoint Payment

Sebelum membuka Pull Request yang menyentuh controller atau gateway di `src/modules/payment/`, pastikan seluruh poin ini terpenuhi:

- [ ] Apakah `userId` diambil dari `request.user.id` (bukan dari body/query DTO)?
- [ ] Apakah nominal tagihan selalu berasal dari `ORDER_CONTRACT.getOrderById()` (bukan `dto.amount`)?
- [ ] Apakah endpoint admin memakai `@UseGuards(JwtAuthGuard, PermissionsGuard)` dengan `payment:read` atau `payment:refund` (bukan `payment:manage`)?
- [ ] Apakah endpoint webhook memakai `@SkipRateLimit()` dan verifikasi `crypto.timingSafeEqual`?
- [ ] Apakah rute statis (`GET`) berada di atas `@Get(':orderId')`?
- [ ] Apakah setiap mutasi status pembayaran memakai query atomik (`updateMany` / `FOR UPDATE`) dan menulis `PaymentLog`?

## 6. Referensi Terkait

- [Katalog Permission & RBAC Payment](../40-security/permission-catalog.md)
- [Kontrol Keamanan & Security Backlog](../40-security/security-controls.md)
- [Kesalahan Umum (Common Pitfalls)](./common-pitfalls.md)
