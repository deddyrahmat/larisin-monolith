import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
  NotificationType,
} from '@prisma/client-notification';
import { NotificationService } from './notification.service.js';

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);
  constructor(private readonly notificationService: NotificationService) {}

  private notify(
    event: any,
    type: NotificationType,
    category: NotificationCategory,
    channels: NotificationChannel[],
    key: string,
    title: string,
    body: string,
    sourceService: string,
    referenceType?: string,
    referenceId?: string,
    email?: string,
  ) {
    return this.notificationService.createAndDispatch({
      userId: event.userId || event.shopId || 'system',
      type,
      category,
      priority:
        category === NotificationCategory.SECURITY
          ? NotificationPriority.CRITICAL
          : NotificationPriority.TRANSACTIONAL,
      channels,
      idempotencyKey: key,
      title,
      body,
      actionUrl: event.actionUrl,
      sourceService,
      referenceId,
      referenceType,
      templateData: {
        ...event,
        orderNumber:
          event.orderNumber ||
          event.parentOrderId ||
          event.subOrderId ||
          event.orderId,
        timestamp: event.timestamp || new Date().toISOString(),
      },
      overrideEmail:
        email ||
        event.customerEmail ||
        event.userEmail ||
        event.vendorEmail ||
        event.email,
    });
  }

  @OnEvent('parent_order.created')
  handleParentOrderCreated(event: any) {
    return this.notify(
      event,
      NotificationType.ORDER_CREATED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `ORDER_CREATED:${event.parentOrderId}`,
      'Pesanan Berhasil Dibuat',
      `Pesanan #${event.parentOrderId} berhasil dibuat dan menunggu pembayaran.`,
      'order-service',
      'ORDER',
      event.parentOrderId,
      event.customerEmail,
    );
  }
  @OnEvent('order.new_seller')
  handleOrderNewSeller(event: any) {
    return this.notify(
      event,
      NotificationType.ORDER_NEW_SELLER,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `ORDER_NEW_SELLER:${event.subOrderId}`,
      'Ada Pesanan Baru Masuk!',
      `Toko ${event.shopName || ''} menerima pesanan baru #${event.subOrderId}. Segera siapkan pesanan.`,
      'order-service',
      'ORDER',
      event.subOrderId,
      event.vendorEmail,
    );
  }
  @OnEvent('suborder.shipped')
  handleSubOrderShipped(event: any) {
    return this.notify(
      event,
      NotificationType.ORDER_SHIPPED,
      NotificationCategory.TRANSACTIONAL,
      [
        NotificationChannel.EMAIL,
        NotificationChannel.PUSH,
        NotificationChannel.IN_APP,
      ],
      `ORDER_SHIPPED:${event.subOrderId}`,
      'Pesananmu Sedang Dikirim!',
      `Pesanan dari ${event.shopName || 'toko'} sudah dikirim dengan resi ${event.trackingNumber}.`,
      'order-service',
      'ORDER',
      event.subOrderId,
      event.customerEmail,
    );
  }
  @OnEvent('suborder.completed')
  async handleSubOrderCompleted(event: any) {
    await this.notify(
      event,
      NotificationType.ORDER_COMPLETED,
      NotificationCategory.TRANSACTIONAL,
      [
        NotificationChannel.EMAIL,
        NotificationChannel.PUSH,
        NotificationChannel.IN_APP,
      ],
      `ORDER_COMPLETED:${event.subOrderId}:buyer`,
      'Pesanan Selesai - Berikan Ulasan!',
      `Pesanan #${event.subOrderId} telah selesai. Yuk, bagikan kepuasan belanja Anda dengan memberi ulasan!`,
      'order-service',
      'ORDER',
      event.subOrderId,
      event.customerEmail,
    );
    if (event.vendorEmail || event.shopId)
      await this.notify(
        { ...event, userId: event.shopId },
        NotificationType.VENDOR_WALLET_DISBURSEMENT,
        NotificationCategory.TRANSACTIONAL,
        [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
        `VENDOR_WALLET_DISBURSEMENT:${event.subOrderId}:seller`,
        `Dana Penjualan #${event.subOrderId} Masuk ke Saldo Toko`,
        'Pesanan selesai. Dana penjualan telah diteruskan ke dompet toko.',
        'order-service',
        'ORDER',
        event.subOrderId,
        event.vendorEmail,
      );
  }
  @OnEvent('suborder.cancel_requested')
  async handleSubOrderCancelRequested(event: any) {
    // 1. Notifikasi ke Seller (Vendor) via Email & In-App Navbar (SLA 24 Jam)
    await this.notify(
      { ...event, userId: event.shopId },
      NotificationType.ORDER_CANCELLED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `CANCEL_REQUEST:${event.subOrderId}:${Date.now()}`,
      `[Penting - SLA 24 Jam] Permintaan Pembatalan Pesanan #${event.subOrderId}`,
      `Pembeli mengajukan pembatalan untuk pesanan #${event.subOrderId}. Alasan: ${event.reason || 'Dibatalkan oleh pembeli'}. Mohon tanggapi dalam 24 jam sebelum sistem membatalkan otomatis.`,
      'order-service',
      'ORDER',
      event.subOrderId,
      event.vendorEmail,
    );

    // 2. Notifikasi konfirmasi ke Pembeli (B2C)
    if (event.customerEmail || event.userId) {
      await this.notify(
        event,
        NotificationType.ORDER_CANCELLED,
        NotificationCategory.TRANSACTIONAL,
        [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
        `CANCEL_REQUEST_BUYER:${event.subOrderId}:${Date.now()}`,
        `Permintaan Pembatalan Pesanan #${event.subOrderId} Terkirim`,
        `Permintaan pembatalan pesanan #${event.subOrderId} telah diteruskan ke penjual. Penjual memiliki waktu 24 jam untuk merespons.`,
        'order-service',
        'ORDER',
        event.subOrderId,
        event.customerEmail,
      );
    }
  }

  @OnEvent('payment.refund_processed')
  async handlePaymentRefundProcessed(event: any) {
    await this.notify(
      event,
      NotificationType.PAYMENT_REFUND_SUCCESS,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `REFUND_SUCCESS:${event.refundId || event.orderId}`,
      'Pengembalian Dana Berhasil',
      `Dana sebesar Rp ${(event.amount || 0).toLocaleString()} untuk pesanan #${event.orderId} telah berhasil dikembalikan ke ${event.destination || 'metode pembayaran Anda'}.`,
      'payment-service',
      'PAYMENT',
      event.orderId,
      event.customerEmail,
    );
  }

  @OnEvent('suborder.cancelled')
  async handleSubOrderCancelled(event: any) {
    await this.notify(
      event,
      NotificationType.ORDER_CANCELLED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `ORDER_CANCELLED:${event.subOrderId}:buyer`,
      `Pemberitahuan Pembatalan Pesanan #${event.subOrderId}`,
      `Pesanan #${event.subOrderId} telah dibatalkan. Alasan: ${event.reason || 'Dibatalkan oleh sistem'}`,
      'order-service',
      'ORDER',
      event.subOrderId,
      event.customerEmail,
    );
    if (event.vendorEmail)
      await this.notify(
        { ...event, userId: event.shopId },
        NotificationType.ORDER_CANCELLED,
        NotificationCategory.TRANSACTIONAL,
        [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
        `ORDER_CANCELLED:${event.subOrderId}:seller`,
        `Pesanan #${event.subOrderId} Dibatalkan`,
        `Pesanan #${event.subOrderId} di toko ${event.shopName || ''} telah dibatalkan.`,
        'order-service',
        'ORDER',
        event.subOrderId,
        event.vendorEmail,
      );
  }
  @OnEvent('payment.success')
  handlePaymentSuccess(event: any) {
    return this.notify(
      event,
      NotificationType.PAYMENT_SUCCESS,
      NotificationCategory.TRANSACTIONAL,
      [
        NotificationChannel.EMAIL,
        NotificationChannel.PUSH,
        NotificationChannel.IN_APP,
      ],
      `PAYMENT_SUCCESS:${event.paymentId || event.parentOrderId}`,
      'Pembayaran Berhasil!',
      `Pembayaran sebesar Rp${Number(event.amount).toLocaleString('id-ID')} untuk pesanan #${event.parentOrderId} telah dikonfirmasi.`,
      'payment-service',
      'PAYMENT',
      event.paymentId || event.parentOrderId,
      event.customerEmail,
    );
  }
  @OnEvent('payment.failed')
  handlePaymentFailed(event: any) {
    return this.notify(
      event,
      NotificationType.PAYMENT_FAILED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `PAYMENT_FAILED:${event.paymentId || event.parentOrderId}`,
      'Pembayaran Gagal',
      `Pembayaran pesananmu gagal. Alasan: ${event.reason || 'Terjadi kesalahan sistem'}`,
      'payment-service',
      'PAYMENT',
      event.paymentId || event.parentOrderId,
      event.customerEmail,
    );
  }
  @OnEvent('payment.expired')
  handlePaymentExpired(event: any) {
    return this.notify(
      event,
      NotificationType.PAYMENT_EXPIRED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `PAYMENT_EXPIRED:${event.paymentId || event.orderId}`,
      'Batas Waktu Pembayaran Habis',
      'Pesananmu dibatalkan otomatis karena melewati batas waktu pembayaran.',
      'payment-service',
      'PAYMENT',
      event.orderId,
      event.customerEmail,
    );
  }
  @OnEvent('user.staff_invited')
  handleStaffInvited(event: any) {
    return this.notify(
      event,
      NotificationType.USER_STAFF_INVITATION,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL],
      `USER_STAFF_INVITATION:${event.email}:${event.shopId}:${event.inviteId || event.timestamp || Date.now()}`,
      `Undangan bergabung ke ${event.shopName}`,
      `Anda diundang sebagai ${event.roleName}`,
      'user-service',
      'USER',
      event.userId,
      event.email,
    );
  }
  @OnEvent('user.registered')
  handleUserRegistered(event: any) {
    return this.notify(
      event,
      NotificationType.USER_WELCOME,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `USER_WELCOME:${event.userId}`,
      'Selamat Datang di Larisin!',
      `Halo ${event.firstName}, selamat bergabung di Larisin.`,
      'user-service',
      'USER',
      event.userId,
      event.email,
    );
  }
  @OnEvent('user.password_reset')
  @OnEvent('user.password_reset_requested')
  handlePasswordReset(event: any) {
    return this.notify(
      event,
      NotificationType.USER_PASSWORD_RESET,
      NotificationCategory.SECURITY,
      [NotificationChannel.EMAIL],
      `USER_PASSWORD_RESET:${event.userId}:${event.resetToken}`,
      'Reset Password Anda',
      'Permintaan reset password telah diterima.',
      'user-service',
      'USER',
      event.userId,
      event.email,
    );
  }
  @OnEvent('auth.otp_requested')
  handleOtpRequested(event: any) {
    if (!event.otp) {
      this.logger.error(
        `Empty OTP code received for ${event.email}, dispatch aborted.`,
      );
      return;
    }
    const purpose = String(event.purpose || 'REGISTRATION').toUpperCase();
    const expiresIn = event.expiresInMinutes || 5;
    let title = 'Verifikasi Pendaftaran Akun';
    let body = `Kode OTP verifikasi akun baru Anda adalah ${event.otp}. Berlaku selama ${expiresIn} menit.`;

    if (purpose === 'WITHDRAWAL') {
      title = 'Otorisasi Penarikan Saldo Dompet';
      body = `Kode OTP konfirmasi penarikan saldo dompet toko Anda adalah ${event.otp}. Berlaku selama ${expiresIn} menit.`;
    } else if (purpose === 'LOGIN_2FA') {
      title = 'Verifikasi Masuk Akun (2FA)';
      body = `Kode OTP verifikasi masuk akun Anda adalah ${event.otp}. Berlaku selama ${expiresIn} menit.`;
    } else if (purpose === 'PASSWORD_RESET') {
      title = 'Verifikasi Reset Kata Sandi';
      body = `Kode OTP reset kata sandi Anda adalah ${event.otp}. Berlaku selama ${expiresIn} menit.`;
    } else if (purpose === 'PHONE_CHANGE') {
      title = 'Verifikasi Perubahan Nomor Telepon';
      body = `Kode OTP verifikasi perubahan nomor telepon Anda adalah ${event.otp}. Berlaku selama ${expiresIn} menit.`;
    }

    return this.notify(
      { ...event, userId: event.userId || 'unregistered', purpose, expiresInMinutes: expiresIn },
      NotificationType.USER_EMAIL_VERIFICATION,
      NotificationCategory.SECURITY,
      [NotificationChannel.EMAIL],
      `USER_EMAIL_VERIFICATION:${event.email}:${purpose}:${event.timestamp || Date.now()}`,
      title,
      body,
      'user-service',
      'USER',
      undefined,
      event.email,
    );
  }
  @OnEvent('security.alert')
  handleSecurityAlert(event: any) {
    return this.notify(
      event,
      NotificationType.USER_SECURITY_ALERT,
      NotificationCategory.SECURITY,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `USER_SECURITY_ALERT:${event.email}:${event.timestamp}`,
      'Peringatan Keamanan Akun',
      `Terdeteksi aktivitas keamanan pada akun Anda: ${event.reason || 'Percobaan mencurigakan'}. IP: ${event.ipAddress || 'Tidak diketahui'}.`,
      'user-service',
      'USER',
      event.userId,
      event.email,
    );
  }
  @OnEvent('vendor.created')
  handleVendorCreated(event: any) {
    return this.notify(
      event,
      NotificationType.VENDOR_REGISTERED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_REGISTERED:${event.shopId}`,
      `Selamat! Toko ${event.shopName} Berhasil Didaftarkan`,
      `Toko ${event.shopName} telah aktif dan siap digunakan untuk berjualan di Larisin.`,
      'vendor-service',
      'VENDOR',
      event.shopId,
      event.userEmail,
    );
  }
  @OnEvent('vendor.verification_requested')
  handleVerificationRequested(event: any) {
    return this.notify(
      event,
      NotificationType.VENDOR_VERIFICATION_SUBMITTED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_VERIFICATION_SUBMITTED:${event.shopId}:${event.timestamp || Date.now()}`,
      `Dokumen Verifikasi Toko ${event.shopName || ''} Sedang Ditinjau`,
      'Pengajuan verifikasi toko Anda telah diterima dan sedang ditinjau oleh tim admin.',
      'vendor-service',
      'VENDOR',
      event.shopId,
      event.userEmail,
    );
  }
  @OnEvent('vendor.verified')
  handleVendorVerified(event: any) {
    return this.notify(
      event,
      NotificationType.VENDOR_VERIFICATION_APPROVED,
      NotificationCategory.TRANSACTIONAL,
      [
        NotificationChannel.EMAIL,
        NotificationChannel.IN_APP,
        NotificationChannel.PUSH,
      ],
      `VENDOR_VERIFIED:${event.shopId}`,
      `Selamat! Toko ${event.shopName || ''} Resmi Terverifikasi`,
      'Verifikasi toko Anda berhasil.',
      'vendor-service',
      'VENDOR',
      event.shopId,
      event.userEmail,
    );
  }
  @OnEvent('vendor.approved')
  handleVendorApproved(event: any) {
    return this.notify(
      event,
      NotificationType.VENDOR_VERIFICATION_APPROVED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_APPROVED:${event.shopId}`,
      `Toko ${event.shopName || ''} Telah Disetujui Admin`,
      'Pendaftaran dan verifikasi toko Anda telah disetujui.',
      'vendor-service',
      'VENDOR',
      event.shopId,
      event.userEmail,
    );
  }
  @OnEvent('vendor.verification_rejected')
  handleVerificationRejected(event: any) {
    return this.notify(
      event,
      NotificationType.VENDOR_VERIFICATION_REJECTED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_VERIFICATION_REJECTED:${event.shopId}:${event.timestamp || Date.now()}`,
      `Verifikasi Dokumen Toko ${event.shopName || ''} Perlu Perbaikan`,
      `Pengajuan verifikasi dokumen toko Anda belum dapat disetujui. Alasan: ${event.reason || 'Dokumen tidak sesuai'}`,
      'vendor-service',
      'VENDOR',
      event.shopId,
      event.userEmail,
    );
  }
  @OnEvent('vendor.suspended')
  handleVendorSuspended(event: any) {
    return this.notify(
      event,
      NotificationType.VENDOR_SUSPENDED,
      NotificationCategory.SECURITY,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_SUSPENDED:${event.shopId}:${event.timestamp || Date.now()}`,
      `Pemberitahuan Penangguhan Toko ${event.shopName || ''}`,
      `Operasional toko Anda ditangguhkan karena: ${event.reason || 'Pelanggaran syarat & ketentuan'}`,
      'vendor-service',
      'VENDOR',
      event.shopId,
      event.userEmail,
    );
  }
  @OnEvent('vendor.withdrawal_requested')
  handleWithdrawalRequested(event: any) {
    const data = event?.value || event;
    return this.notify(
      data,
      NotificationType.VENDOR_WALLET_DISBURSEMENT,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_WITHDRAWAL_REQUESTED:${data.withdrawalId}`,
      'Pengajuan Penarikan Saldo Diproses',
      `Permintaan penarikan saldo sebesar Rp ${(Number(data.amount) || 0).toLocaleString('id-ID')} sedang ditinjau.`,
      'vendor-service',
      'WITHDRAWAL',
      data.withdrawalId,
      data.userEmail,
    );
  }
  @OnEvent('withdrawal.completed')
  @OnEvent('vendor.withdrawal_success')
  handleWithdrawalSuccess(event: any) {
    const data = event?.value || event;
    return this.notify(
      data,
      NotificationType.VENDOR_WITHDRAWAL_SUCCESS,
      NotificationCategory.TRANSACTIONAL,
      [
        NotificationChannel.EMAIL,
        NotificationChannel.IN_APP,
        NotificationChannel.PUSH,
      ],
      `VENDOR_WITHDRAWAL_SUCCESS:${data.withdrawalId}`,
      'Penarikan Saldo Berhasil Ditransfer!',
      `Dana penarikan sebesar Rp ${(Number(data.amount) || 0).toLocaleString('id-ID')} telah berhasil ditransfer.`,
      'vendor-service',
      'WITHDRAWAL',
      data.withdrawalId,
      data.userEmail,
    );
  }
  @OnEvent('withdrawal.rejected')
  @OnEvent('vendor.withdrawal_failed')
  handleWithdrawalFailed(event: any) {
    const data = event?.value || event;
    return this.notify(
      data,
      NotificationType.VENDOR_WITHDRAWAL_FAILED,
      NotificationCategory.TRANSACTIONAL,
      [NotificationChannel.EMAIL, NotificationChannel.IN_APP],
      `VENDOR_WITHDRAWAL_FAILED:${data.withdrawalId}`,
      'Penarikan Saldo Toko Belum Berhasil',
      `Permintaan penarikan saldo belum berhasil. Alasan: ${data.reason || 'Data rekening tidak sesuai'}.`,
      'vendor-service',
      'WITHDRAWAL',
      data.withdrawalId,
      data.userEmail,
    );
  }
}
