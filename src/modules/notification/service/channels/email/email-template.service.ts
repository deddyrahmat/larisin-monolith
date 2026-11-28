import { Injectable, Logger } from '@nestjs/common';
import handlebars from 'handlebars';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import { NotificationType } from '@prisma/client-notification';
import { NotificationPrismaService } from '../../../repository/notification-prisma.service.js';

@Injectable()
export class EmailTemplateService {
  private readonly logger = new Logger(EmailTemplateService.name);
  private baseTemplate: handlebars.TemplateDelegate | null = null;
  private partialsLoaded = false;
  private helpersRegistered = false;

  constructor(private readonly prisma: NotificationPrismaService) {
    this.registerHelpers();
  }

  private registerHelpers() {
    if (this.helpersRegistered) return;

    handlebars.registerHelper('formatRupiah', (context: any) => {
      if (context === undefined || context === null) return 'Rp 0';
      const num = typeof context === 'string' ? parseFloat(context) : Number(context);
      if (isNaN(num)) return 'Rp 0';
      return new Intl.NumberFormat('id-ID', {
        style: 'currency',
        currency: 'IDR',
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(num);
    });

    handlebars.registerHelper('formatDate', (context: any) => {
      if (!context) return '-';
      try {
        const date = new Date(context);
        if (isNaN(date.getTime())) return String(context);
        return date.toLocaleDateString('id-ID', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Jakarta',
        }) + ' WIB';
      } catch {
        return String(context);
      }
    });

    handlebars.registerHelper('eq', function (a, b) {
      if (typeof a === 'string' && typeof b === 'string') {
        return a.trim().toUpperCase() === b.trim().toUpperCase();
      }
      return a === b;
    });

    handlebars.registerHelper('neq', function (a, b) {
      if (typeof a === 'string' && typeof b === 'string') {
        return a.trim().toUpperCase() !== b.trim().toUpperCase();
      }
      return a !== b;
    });

    handlebars.registerHelper('or', function (...args) {
      args.pop(); // Remove Handlebars options
      return args.some(Boolean);
    });

    handlebars.registerHelper('and', function (...args) {
      args.pop(); // Remove Handlebars options
      return args.every(Boolean);
    });

    handlebars.registerHelper('gt', function (a, b) {
      return Number(a) > Number(b);
    });

    handlebars.registerHelper('gte', function (a, b) {
      return Number(a) >= Number(b);
    });

    handlebars.registerHelper('lt', function (a, b) {
      return Number(a) < Number(b);
    });

    handlebars.registerHelper('lte', function (a, b) {
      return Number(a) <= Number(b);
    });

    handlebars.registerHelper('multiply', function (a, b) {
      return (Number(a) || 0) * (Number(b) || 0);
    });

    handlebars.registerHelper('add', function (a, b) {
      return (Number(a) || 0) + (Number(b) || 0);
    });

    handlebars.registerHelper('json', function (context) {
      return JSON.stringify(context, null, 2);
    });

    handlebars.registerHelper('defaultVal', function (val, fallback) {
      return val !== undefined && val !== null && val !== '' ? val : fallback;
    });

    handlebars.registerHelper('concat', function (...args) {
      // Remove the last argument, which is the Handlebars options object
      args.pop();
      return args.join('');
    });

    this.helpersRegistered = true;
  }

  private getTemplatesDir(): string {
    const candidates = [
      process.env.EMAIL_TEMPLATES_DIR,
      path.join(process.cwd(), 'templates', 'email'),
      path.join(process.cwd(), 'larisin-monolith', 'templates', 'email'),
      path.resolve(process.cwd(), '../templates/email'),
      path.resolve(process.cwd(), '../larisin-monolith/templates/email'),
    ];
    for (const candidate of candidates) {
      if (candidate) {
        try {
          if (fsSync.existsSync(candidate)) return candidate;
        } catch {}
      }
    }
    return path.join(process.cwd(), 'templates', 'email');
  }

  private async loadPartials() {
    if (this.partialsLoaded) return;

    try {
      const templatesDir = this.getTemplatesDir();
      const partialsDir = path.join(templatesDir, 'partials');

      const headerPath = path.join(partialsDir, 'header.hbs');
      const footerPath = path.join(partialsDir, 'footer.hbs');

      if (await this.fileExists(headerPath)) {
        handlebars.registerPartial('header', await fs.readFile(headerPath, 'utf8'));
      }
      if (await this.fileExists(footerPath)) {
        handlebars.registerPartial('footer', await fs.readFile(footerPath, 'utf8'));
      }

      const basePath = path.join(templatesDir, 'base.hbs');
      if (await this.fileExists(basePath)) {
        this.baseTemplate = handlebars.compile(await fs.readFile(basePath, 'utf8'));
      }

      this.partialsLoaded = true;
    } catch (error) {
      this.logger.warn('Failed to load email partials or base template: ' + (error instanceof Error ? error.message : error));
    }
  }

  async render(
    type: NotificationType,
    data: Record<string, any>,
  ): Promise<{ subject: string; html: string }> {
    this.registerHelpers();
    await this.loadPartials();

    const template = await this.prisma.notificationTemplate.findUnique({
      where: { type },
    });
    
    let subjectTemplate = template?.subjectTemplate || this.getDefaultSubject(type, data);
    let bodyTemplateStr = template?.bodyTemplate;

    if (!bodyTemplateStr) {
      const fileName = `${type.toLowerCase().replace(/_/g, '-')}.hbs`;
      const templatesDir = this.getTemplatesDir();
      const filePath = path.join(templatesDir, fileName);
      if (await this.fileExists(filePath)) {
        bodyTemplateStr = await fs.readFile(filePath, 'utf8');
      } else {
        bodyTemplateStr = `
          <div style="padding: 20px; font-family: sans-serif;">
            <h2 style="color: #1e293b;">{{title}}</h2>
            <p style="color: #475569; font-size: 15px; line-height: 1.6;">{{body}}</p>
            {{#if actionUrl}}
              <div style="margin-top: 24px;">
                <a href="{{actionUrl}}" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600; display: inline-block;">Lihat Rincian</a>
              </div>
            {{/if}}
          </div>
        `;
      }
    }

    const bodyCompiled = handlebars.compile(bodyTemplateStr);
    const bodyHtml = bodyCompiled(data);

    let finalHtml = bodyHtml;
    if (this.baseTemplate) {
      finalHtml = this.baseTemplate({
        ...data,
        body: new handlebars.SafeString(bodyHtml),
        title: data.title || this.getDefaultSubject(type, data),
        currentYear: new Date().getFullYear(),
      });
    }

    const subjectCompiled = handlebars.compile(subjectTemplate);
    const subject = subjectCompiled(data);

    return { subject, html: finalHtml };
  }

  getDefaultSubject(type: NotificationType, data?: Record<string, any>): string {
    if (type === NotificationType.USER_EMAIL_VERIFICATION) {
      const purpose = String(data?.purpose || '').toUpperCase();
      switch (purpose) {
        case 'LOGIN_2FA':
          return '[Larisin] Kode Verifikasi (OTP) Masuk Akun: {{otp}} 🔒';
        case 'PASSWORD_RESET':
          return '[Larisin] Kode Verifikasi (OTP) Reset Kata Sandi: {{otp}} 🔑';
        case 'WITHDRAWAL':
          return '[Larisin] Kode Verifikasi (OTP) Penarikan Saldo Toko: {{otp}} 💰';
        case 'PHONE_CHANGE':
          return '[Larisin] Kode Verifikasi (OTP) Perubahan Nomor Telepon: {{otp}} 📱';
        case 'REGISTRATION':
        default:
          return '[Larisin] Kode Verifikasi (OTP) Pendaftaran Akun: {{otp}}';
      }
    }

    const subjects: Partial<Record<NotificationType, string>> = {
      // === USER ===
      USER_WELCOME: '[Larisin] Selamat Datang di Larisin, {{firstName}}! 🛍️',
      USER_PASSWORD_RESET: '[Larisin] Permintaan Reset Password Akun 🔒',
      USER_EMAIL_VERIFICATION: '[Larisin] Verifikasi Alamat Email Anda',
      USER_SECURITY_ALERT: '[Larisin] Peringatan Keamanan Akun',
      USER_STAFF_INVITATION: '[Larisin] Undangan Bergabung ke {{shopName}}',

      // === ORDER (BUYER & SELLER) ===
      ORDER_CREATED: '[Larisin] Menunggu Pembayaran - Pesanan #{{orderNumber}}',
      ORDER_NEW_SELLER: '[Larisin Seller] Ada Pesanan Baru Masuk! - #{{orderNumber}} 📦',
      ORDER_CONFIRMED: '[Larisin] Pesanan #{{orderNumber}} Telah Dikonfirmasi Penjual',
      ORDER_SHIPPED: '[Larisin] Pesanan #{{orderNumber}} Sedang Dikirim 🚚',
      ORDER_ARRIVED: '[Larisin] Pesanan #{{orderNumber}} Telah Tiba di Lokasi Tujuan 📍',
      ORDER_COMPLETED: '[Larisin] Pesanan #{{orderNumber}} Telah Selesai - Berikan Ulasan! ⭐',
      ORDER_CANCELLED: '[Larisin] Pemberitahuan Pembatalan Pesanan #{{orderNumber}} ❌',

      // === PAYMENT ===
      PAYMENT_CREATED: '[Larisin] Instruksi Pembayaran Pesanan #{{orderNumber}}',
      PAYMENT_SUCCESS: '[Larisin] Pembayaran Berhasil - Invoice #{{orderNumber}} 💳',
      PAYMENT_FAILED: '[Larisin] Pembayaran Gagal untuk Pesanan #{{orderNumber}} ⚠️',
      PAYMENT_EXPIRED: '[Larisin] Waktu Pembayaran Habis untuk Pesanan #{{orderNumber}} ⏳',
      PAYMENT_REFUND_INITIATED: '[Larisin] Pengembalian Dana Sedang Diproses - #{{orderNumber}}',
      PAYMENT_REFUND_SUCCESS: '[Larisin] Pengembalian Dana Berhasil - #{{orderNumber}} 💰',

      // === VENDOR LIFECYCLE & WALLET ===
      VENDOR_REGISTERED: '[Larisin Seller] Selamat! Toko {{shopName}} Berhasil Didaftarkan 🎉',
      VENDOR_VERIFICATION_SUBMITTED: '[Larisin Seller] Dokumen Verifikasi Toko {{shopName}} Sedang Ditinjau ⏳',
      VENDOR_VERIFICATION_APPROVED: '[Larisin Seller] Selamat! Toko {{shopName}} Resmi Terverifikasi ✅',
      VENDOR_VERIFICATION_REJECTED: '[Larisin Seller] Perhatian: Verifikasi Toko {{shopName}} Memerlukan Perbaikan ⚠️',
      VENDOR_SUSPENDED: '[Larisin Seller] Pemberitahuan Penangguhan Akun Toko {{shopName}} ⛔',
      VENDOR_WALLET_DISBURSEMENT: '[Larisin Seller] Dana Penjualan #{{orderNumber}} Masuk ke Saldo Toko 💰',
      VENDOR_WITHDRAWAL_SUCCESS: '[Larisin Seller] Penarikan Saldo Toko Berhasil Ditransfer 💸',
      VENDOR_WITHDRAWAL_FAILED: '[Larisin Seller] Penarikan Saldo Toko Gagal Diproses ⚠️',
      VENDOR_ACCOUNT_VERIFIED: '[Larisin Seller] Akun Toko Anda Telah Terverifikasi Penuh',

      // === REVIEW ===
      REVIEW_REMINDER_D3: '[Larisin] Yuk, Beri Ulasan untuk Produk yang Telah Kamu Terima!',
      REVIEW_RECEIVED: '[Larisin Seller] Toko Anda Menerima Ulasan Baru ⭐',
    };
    return subjects[type] || 'Notifikasi Baru dari Larisin';
  }

  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
