import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Decimal } from 'decimal.js';
import { Prisma } from '@prisma/client-order';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type {
  IProductContract,
  StockReservationItem,
} from '../../product-catalog/contract/product.contract.js';
import { ConflictAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { PAYMENT_CONTRACT } from '../../payment/contract/payment.contract.js';
import type {
  IPaymentContract,
  OrderPaymentRefundSummary,
} from '../../payment/contract/payment.contract.js';
import { InternalShippingService } from './internal-shipping.service.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import { VoucherQueryDto } from '../dto/voucher.dto.js';
import {
  VendorTopProductsQueryDto,
  ExportReportRequestDto,
  AdminVendorsSummaryQueryDto,
  AdminTopProductsQueryDto,
  LedgerReportQueryDto,
} from '../dto/report-query.dto.js';
import {
  ReportExporterService,
  ReportColumnConfig,
  GeneratedReportResult,
} from '../../../core/services/report-exporter.service.js';
import {
  CreateParentOrderDto,
  ParentOrderResponseDto,
  SubOrderResponseDto,
} from '../dto/order.dto.js';
import {
  CreateSubOrderDisputeDto,
  RespondSubOrderDisputeDto,
  ShipSubOrderReturnDto,
  MediateSubOrderDisputeDto,
} from '../dto/dispute.dto.js';
import type { SubOrderStatus, DisputeStatus } from '@prisma/client-order';

interface GetAllParentOrdersOptions {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface GetUserOrdersOptions {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

@Injectable()
export class ParentOrderService {
  private readonly logger = new Logger(ParentOrderService.name);

  private inMemoryVouchers: any[] = [
    {
      id: 'voucher-50k',
      code: 'GADGETON50K',
      description: 'Potongan Rp 50.000 untuk pembelian gadget minimal Rp 1.000.000.',
      discountAmount: new Decimal(50000),
      minPurchase: new Decimal(1000000),
      quota: 500,
      claimedCount: 42,
      isActive: true,
      startsAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'voucher-100k',
      code: 'PROMO100K',
      description: 'Diskon Rp 100.000 untuk pembelian aksesoris & gadget pilihan.',
      discountAmount: new Decimal(100000),
      minPurchase: new Decimal(2000000),
      quota: 500,
      claimedCount: 18,
      isActive: true,
      startsAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];

  private inMemoryUserVouchers: Array<{
    id: string;
    userId: string;
    voucherId: string;
    isUsed: boolean;
    createdAt: Date;
  }> = [];

  constructor(
    private readonly prisma: OrderPrismaService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(VENDOR_CONTRACT) private readonly vendorContract: IVendorContract,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
    private readonly shippingGatewayClient: InternalShippingService,
    private readonly reportExporterService: ReportExporterService,
    @Optional()
    @Inject(forwardRef(() => PAYMENT_CONTRACT))
    private readonly paymentContract?: IPaymentContract,
  ) {}

  /**
   * Mengelompokkan item keranjang berdasarkan shopId
   * untuk persiapan split order multi-vendor.
   */
  private groupItemsByShop(
    items: Array<{
      productId: string;
      shopId: string;
      quantity: number;
      price: number;
      productName: string;
    }>,
  ): Map<string, typeof items> {
    const grouped = new Map<string, typeof items>();

    for (const item of items) {
      if (!grouped.has(item.shopId)) {
        grouped.set(item.shopId, []);
      }
      grouped.get(item.shopId)!.push(item);
    }

    return grouped;
  }

  /**
   * Mendeteksi batasan kategori voucher berdasarkan metadata, kode, atau deskripsi.
   */
  public getVoucherTargetCategory(voucher: {
    code: string;
    description?: string;
  }): {
    hasRestriction: boolean;
    categoryKeywords: string[];
    excludedCategories: string[];
    categoryDisplayName: string;
  } {
    const text = `${voucher.code} ${voucher.description || ''}`.toLowerCase();

    // 1. Khusus Aksesoris
    if (
      text.includes('khusus aksesoris') ||
      text.includes('hanya aksesoris') ||
      voucher.code.toUpperCase().includes('AKSESORIS')
    ) {
      return {
        hasRestriction: true,
        categoryKeywords: [
          'aksesoris', 'accessory', 'kabel', 'cable', 'charger', 'casing', 'case',
          'adaptor', 'powerbank', 'mouse', 'keyboard', 'tempered glass', 'hub', 'stand', 'holder'
        ],
        excludedCategories: [],
        categoryDisplayName: 'Aksesoris',
      };
    }

    // 2. Khusus Smart Home
    if (
      text.includes('khusus smart home') ||
      text.includes('hanya smart home') ||
      voucher.code.toUpperCase().includes('SMARTHOME')
    ) {
      return {
        hasRestriction: true,
        categoryKeywords: [
          'smart home', 'smarthome', 'iot', 'cctv', 'ip cam', 'lampu pintar', 'sensor',
          'colokan pintar', 'smart plug', 'smart bulb', 'bardi'
        ],
        excludedCategories: [],
        categoryDisplayName: 'Smart Home',
      };
    }

    // 3. Khusus Audio & Sound
    if (
      text.includes('khusus audio') ||
      text.includes('hanya audio') ||
      voucher.code.toUpperCase().includes('AUDIO')
    ) {
      return {
        hasRestriction: true,
        categoryKeywords: [
          'audio', 'speaker', 'headphone', 'headset', 'tws', 'earphone', 'soundbar', 'airpods', 'iem'
        ],
        excludedCategories: [],
        categoryDisplayName: 'Audio & Sound',
      };
    }

    // 4. Khusus Komputer & Laptop
    if (
      text.includes('khusus laptop') ||
      text.includes('khusus komputer') ||
      voucher.code.toUpperCase().includes('LAPTOP')
    ) {
      return {
        hasRestriction: true,
        categoryKeywords: [
          'laptop', 'komputer', 'computer', 'pc', 'notebook', 'macbook', 'desktop', 'gaming-gear',
          'msi', 'asus', 'lenovo', 'acer', 'dell', 'hp', 'thinkpad', 'rog', 'tuf', 'legion'
        ],
        excludedCategories: [],
        categoryDisplayName: 'Komputer & Laptop',
      };
    }

    // 5. Gadget & Elektronik (Kategori Ekosistem Utama Marketplace Gadgeton)
    // Mencakup seluruh domain: Laptop, Komputer, Smartphone, Tablet, Audio, Smartwatch, Smart Home, Kamera, Gaming
    if (
      text.includes('gadget') ||
      text.includes('elektronik') ||
      text.includes('smartphone') ||
      text.includes('handphone') ||
      voucher.code.toUpperCase().includes('GADGET')
    ) {
      return {
        hasRestriction: true,
        categoryKeywords: [
          // Kategori & Subkategori Database
          'elektronik', 'gadget', 'cat_electronics', 'elektronik-gadget',
          'laptop', 'komputer', 'computer', 'pc', 'notebook', 'macbook', 'desktop',
          'smartphone', 'phone', 'hp', 'handphone', 'tablet', 'ipad', 'android', 'ios',
          'audio', 'earphone', 'headphone', 'headset', 'tws', 'speaker', 'soundbar',
          'smartwatch', 'wearable', 'smartband', 'watch',
          'smart home', 'smarthome', 'iot', 'cctv', 'ip cam',
          'gaming', 'kamera', 'camera', 'drone',
          'aksesoris', 'accessory', 'kabel', 'charger', 'casing', 'case', 'powerbank', 'mouse', 'keyboard',
          // Brand & Hardware Identifiers
          'msi', 'asus', 'lenovo', 'acer', 'dell', 'apple', 'samsung', 'xiaomi', 'oppo', 'vivo',
          'realme', 'infinix', 'poco', 'sony', 'canon', 'logitech', 'sandisk', 'bardi',
          'intel', 'amd', 'ryzen', 'rtx', 'gtx', 'geforce', 'core i'
        ],
        // Kategori non-elektronik yang tidak berhak mendapatkan voucher gadget
        excludedCategories: [
          'fashion', 'pakaian', 'streetwear', 'batik', 'jaket', 'hijab', 'gamis', 'tunik',
          'makanan', 'minuman', 'kuliner', 'kopi', 'sambal', 'rendang', 'lauk',
          'kecantikan', 'skincare', 'serum', 'makeup', 'kosmetik', 'parfum', 'bodycare',
          'mebel', 'furnitur', 'jati', 'dekorasi-kamar', 'anyaman', 'olahraga-fitness'
        ],
        categoryDisplayName: 'Gadget & Elektronik',
      };
    }

    // Default: Semua Produk
    return {
      hasRestriction: false,
      categoryKeywords: [],
      excludedCategories: [],
      categoryDisplayName: 'Semua Produk',
    };
  }

  /**
   * [Zero-Trust Security] Authoritative Backend Validation:
   * Memvalidasi kelayakan voucher terhadap produk di keranjang (kategori & nominal minimum).
   * Menghasilkan qualifyingSubtotal, atau melempar BadRequestException jika tidak memenuhi syarat.
   */
  public validateVoucherEligibility(
    voucher: {
      id: string;
      code: string;
      description?: string;
      discountAmount: Decimal | number;
      minPurchase: Decimal | number;
      isActive: boolean;
      startsAt?: Date | string;
      expiresAt: Date | string;
    },
    items: Array<{
      productId: string;
      price: number;
      quantity: number;
      productName?: string;
    }>,
    productMap: Map<string, any>,
    subtotal: Decimal,
  ): {
    qualifyingSubtotal: Decimal;
    discountAmount: Decimal;
    categoryDisplayName: string;
  } {
    const now = new Date();
    // 1. Validasi Keaktifan & Masa Berlaku (Presisi Jam & Menit)
    if (!voucher.isActive) {
      throw new BadRequestException(
        `Voucher ${voucher.code} sedang dinonaktifkan oleh platform.`,
      );
    }
    if (voucher.startsAt && new Date(voucher.startsAt) > now) {
      const startStr = new Date(voucher.startsAt).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      throw new BadRequestException(
        `Voucher ${voucher.code} belum dapat digunakan. Masa berlaku baru akan aktif pada ${startStr} WIB.`,
      );
    }
    if (new Date(voucher.expiresAt) <= now) {
      throw new BadRequestException(
        `Voucher ${voucher.code} telah kedaluwarsa.`,
      );
    }

    const minPurchase = new Decimal(voucher.minPurchase);
    const voucherDiscount = new Decimal(voucher.discountAmount);
    const categoryRule = this.getVoucherTargetCategory(voucher);

    let qualifyingSubtotal = new Decimal(0);
    let matchedItemCount = 0;

    if (categoryRule.hasRestriction) {
      for (const item of items) {
        const prod = productMap.get(item.productId);
        const catName = (prod?.category?.name || '').toLowerCase();
        const catSlug = (prod?.category?.slug || '').toLowerCase();
        const parentCatName = (prod?.category?.parent?.name || '').toLowerCase();
        const parentCatSlug = (prod?.category?.parent?.slug || '').toLowerCase();
        const prodName = (prod?.name || item.productName || '').toLowerCase();

        const combinedText = `${catName} ${catSlug} ${parentCatName} ${parentCatSlug} ${prodName}`.toLowerCase();

        // Cek kategori terlarang (misal voucher khusus gadget dipakai beli batik/kuliner)
        const isExcluded = categoryRule.excludedCategories?.some((exc) =>
          catName.includes(exc) || catSlug.includes(exc) || parentCatName.includes(exc)
        );

        // Cek kecocokan kategori dengan aturan voucher
        const isMatched = !isExcluded && (
          categoryRule.categoryKeywords.some((kw) => combinedText.includes(kw)) ||
          parentCatSlug.includes('elektronik') ||
          parentCatName.includes('elektronik') ||
          parentCatSlug.includes('gadget') ||
          parentCatName.includes('gadget')
        );

        if (isMatched) {
          matchedItemCount += item.quantity;
          qualifyingSubtotal = qualifyingSubtotal.plus(
            new Decimal(item.price).times(item.quantity),
          );
        }
      }

      if (matchedItemCount === 0) {
        throw new BadRequestException(
          `Voucher ${voucher.code} hanya berlaku untuk produk kategori "${categoryRule.categoryDisplayName}". Produk dalam pesanan Anda tidak memenuhi syarat kategori tersebut.`,
        );
      }

      if (qualifyingSubtotal.lt(minPurchase)) {
        const shortfall = minPurchase.minus(qualifyingSubtotal);
        throw new BadRequestException(
          `Syarat voucher ${voucher.code} belum terpenuhi: Total belanja produk kategori "${categoryRule.categoryDisplayName}" minimal Rp ${Number(minPurchase).toLocaleString('id-ID')} (kurang Rp ${Number(shortfall).toLocaleString('id-ID')}).`,
        );
      }
    } else {
      // Platform-wide voucher
      qualifyingSubtotal = subtotal;
      if (subtotal.lt(minPurchase)) {
        const shortfall = minPurchase.minus(subtotal);
        throw new BadRequestException(
          `Syarat voucher ${voucher.code} belum terpenuhi: Total belanja minimal Rp ${Number(minPurchase).toLocaleString('id-ID')} (kurang Rp ${Number(shortfall).toLocaleString('id-ID')}).`,
        );
      }
    }

    const discountAmount = Decimal.min(voucherDiscount, qualifyingSubtotal);
    return {
      qualifyingSubtotal,
      discountAmount,
      categoryDisplayName: categoryRule.categoryDisplayName,
    };
  }

  /**
   * Menghitung total order per toko beserta admin fee dinamis (dari PlatformSettings, default 2%).
   */
  private calculateOrderTotals(
    itemsByShop: Map<string, any[]>,
    shippingByShop: Map<string, number>,
    adminFeePercent: Decimal = new Decimal(2),
  ) {
    let subtotal = new Decimal(0);
    let totalShippingCost = new Decimal(0);
    let totalAdminFee = new Decimal(0);

    const shopTotals = new Map<
      string,
      { subtotal: Decimal; shippingCost: Decimal; adminFee: Decimal }
    >();

    for (const [shopId, items] of itemsByShop.entries()) {
      let shopSubtotal = new Decimal(0);

      for (const item of items) {
        const itemTotal = new Decimal(item.price).times(item.quantity);
        shopSubtotal = shopSubtotal.plus(itemTotal);
        subtotal = subtotal.plus(itemTotal);
      }

      const shippingCost = new Decimal(shippingByShop.get(shopId) ?? 0);
      const adminFee = shopSubtotal.times(adminFeePercent).dividedBy(100);

      shopTotals.set(shopId, {
        subtotal: shopSubtotal,
        shippingCost,
        adminFee,
      });

      totalShippingCost = totalShippingCost.plus(shippingCost);
      totalAdminFee = totalAdminFee.plus(adminFee);
    }

    const totalAmount = subtotal.plus(totalShippingCost);

    return {
      subtotal,
      totalShippingCost,
      totalAdminFee,
      totalAmount,
      shopTotals,
    };
  }

  /**
   * Membuat ParentOrder dan SubOrder untuk multi-vendor checkout.
   *
   * Flow:
   * 1. Validasi semua toko aktif via VendorServiceClient (gRPC → HTTP fallback + timeout)
   * 2. Split item berdasarkan shopId
   * 3. Hitung total + admin fee
   * 4. Simpan 1 ParentOrder + N SubOrder + items
   * 5. Publish event Kafka 'parent_order.created' (opsional)
   */
  async createParentOrder(
    createParentOrderDto: CreateParentOrderDto,
  ): Promise<ParentOrderResponseDto> {
    // 1. Ambil snapshot data produk dari database katalog untuk validasi harga, diskon toko, dan kategori
    const productIds = Array.from(
      new Set(
        (createParentOrderDto.items || [])
          .map((i) => i.productId)
          .filter(Boolean),
      ),
    );
    const productMap =
      productIds.length > 0
        ? await this.productContract.getProductsBatch(productIds)
        : new Map();

    // [Zero-Trust Security] Anti-Price-Tampering: Enforce catalog price & store discount
    for (const item of createParentOrderDto.items || []) {
      const realProd = productMap.get(item.productId);
      if (realProd) {
        let realPrice = new Decimal(realProd.price);
        if (realProd.discountPercent && realProd.discountPercent > 0) {
          realPrice = realPrice
            .times(100 - realProd.discountPercent)
            .dividedBy(100);
        }
        if (Math.abs(Number(realPrice) - Number(item.price)) > 1) {
          this.logger.warn(
            `[Anti-Price Tampering] Item ${item.productId} client price ${item.price} overridden with catalog price ${realPrice}`,
          );
          item.price = Number(realPrice);
        }
        if (!item.productName && realProd.name) {
          item.productName = realProd.name;
        }
      }
    }

    // Kelompokkan item berdasarkan toko
    const itemsByShop = this.groupItemsByShop(createParentOrderDto.items);

    // Validasi semua toko aktif (gRPC/HTTP dengan timeout wajib)
    for (const shopId of itemsByShop.keys()) {
      let shop: Awaited<ReturnType<IVendorContract['getShopDetails']>>;
      try {
        shop = await this.vendorContract.getShopDetails(shopId);
      } catch (error) {
        throw new BadRequestException(
          `Toko ${shopId} tidak dapat dijangkau. Sistem sedang sibuk, coba beberapa saat lagi.`,
        );
      }
      if (shop.status !== 'ACTIVE' && shop.status !== 'ACTIVE_VERIFIED') {
        throw new BadRequestException(
          `Toko ${shopId} tidak aktif, pesanan tidak dapat diproses`,
        );
      }
    }

    // Bangun mapping ongkir per toko dari pilihan user dan VERIFIKASI KE ASALNYA
    const shippingByShop = new Map<string, number>();
    const destinationCityId =
      createParentOrderDto.shippingAddressCityCode || '501';

    const selectedShippingList = createParentOrderDto.selectedShipping || [];
    for (const selection of selectedShippingList) {
      // Find shop origin city id
      let shopOriginId = '501';
      try {
        const shopData = await this.vendorContract.getShopDetails(
          selection.shopId,
        );
        shopOriginId = (shopData as any).shippingGatewayCityId || '501';
      } catch (e) {
        // Fallback
      }

      // Hitung berat total gabungan untuk shop ini dari seluruh item di toko tersebut
      const shopItems = itemsByShop.get(selection.shopId) || [];
      const shopWeight =
        shopItems.reduce((acc, item) => {
          const itemWeight =
            (item as any).weight && Number((item as any).weight) > 0
              ? Number((item as any).weight)
              : 300;
          return acc + item.quantity * itemWeight;
        }, 0) || 1000;

      // Call API to get real cost
      try {
        const realShipping = await this.shippingGatewayClient.getShippingCost({
          origin: shopOriginId,
          destination: destinationCityId,
          weight: shopWeight,
          courier: (selection.courierName || 'jne').toLowerCase(),
        });

        let matchedCost = null;
        if (realShipping && realShipping.costs) {
          for (const c of realShipping.costs) {
            if (
              c.service === selection.courierName ||
              c.cost[0].value === selection.shippingCost
            ) {
              matchedCost = c.cost[0].value;
              break;
            }
          }
        }

        if (
          matchedCost !== null &&
          Math.abs(matchedCost - selection.shippingCost) > 500
        ) {
          throw new BadRequestException(
            `Shipping cost mismatch for shop ${selection.shopId}. Provided: ${selection.shippingCost}, Real: ${matchedCost}`,
          );
        } else if (matchedCost !== null) {
          // Gunakan harga real untuk keamanan
          shippingByShop.set(selection.shopId, matchedCost);
        } else {
          shippingByShop.set(selection.shopId, selection.shippingCost);
        }
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        // Jika API error, fallback ke data user (atau throw error)
        shippingByShop.set(selection.shopId, selection.shippingCost);
      }
    }

    // Ambil konfigurasi tarif komisi platform dari PlatformSettings (Single Source of Truth)
    let dynamicAdminFeePercent = new Decimal(2);
    try {
      const platformSettings = await this.prisma.platformSettings.findUnique({
        where: { id: 'global' },
      });
      if (
        platformSettings?.commissionRate !== undefined &&
        platformSettings?.commissionRate !== null
      ) {
        dynamicAdminFeePercent = new Decimal(platformSettings.commissionRate);
      }
    } catch (err: any) {
      this.logger.warn(
        `Failed to fetch platform settings commissionRate, fallback to 2%: ${err?.message}`,
      );
    }

    // Hitung total keseluruhan
    const {
      subtotal,
      totalShippingCost,
      totalAdminFee,
      totalAmount: calculatedTotalAmount,
      shopTotals,
    } = this.calculateOrderTotals(
      itemsByShop,
      shippingByShop,
      dynamicAdminFeePercent,
    );

    let discountAmount = new Decimal(0);
    let voucherId: string | null = null;
    let userVoucherToMark: string | null = null;

    if (createParentOrderDto.voucherId) {
      if (!createParentOrderDto.userId) {
        throw new BadRequestException(
          'Autentikasi diperlukan. Pengguna harus login untuk menggunakan voucher promo.',
        );
      }

      let userVoucher = await this.prisma.userVoucher.findFirst({
        where: {
          voucherId: createParentOrderDto.voucherId,
          userId: createParentOrderDto.userId,
          isUsed: false,
        },
        include: { voucher: true },
      });

      let targetVoucher: any = userVoucher?.voucher;

      if (!targetVoucher) {
        // Fallback cek in-memory jika data user voucher tersimpan di memori
        const inMemClaim = this.inMemoryUserVouchers.find(
          (uv) =>
            uv.voucherId === createParentOrderDto.voucherId &&
            uv.userId === createParentOrderDto.userId &&
            !uv.isUsed,
        );
        if (inMemClaim) {
          targetVoucher = this.inMemoryVouchers.find(
            (v) => v.id === inMemClaim.voucherId,
          );
        }
      }

      if (!targetVoucher) {
        throw new BadRequestException(
          'Voucher promo tidak ditemukan pada akun Anda, belum diklaim, atau sudah pernah digunakan pada transaksi lain.',
        );
      }

      // [Zero-Trust Security] Validasi Otoritatif Kategori & Minimum Pembelian di Sisi Server
      const validation = this.validateVoucherEligibility(
        targetVoucher,
        createParentOrderDto.items,
        productMap,
        subtotal,
      );

      discountAmount = validation.discountAmount;
      voucherId = targetVoucher.id;
      if (userVoucher) {
        userVoucherToMark = userVoucher.id;
      } else {
        const inMemClaim = this.inMemoryUserVouchers.find(
          (uv) =>
            uv.voucherId === createParentOrderDto.voucherId &&
            uv.userId === createParentOrderDto.userId &&
            !uv.isUsed,
        );
        if (inMemClaim) {
          inMemClaim.isUsed = true;
        }
      }
    }

    const totalAmount = Decimal.max(
      0,
      calculatedTotalAmount.minus(discountAmount),
    );

    // P0-5: Synchronous atomic stock reservation BEFORE persisting orders (anti-overselling / anti-TOCTOU)
    const stockReservationItems: StockReservationItem[] = (
      createParentOrderDto.items || []
    ).map((item) => ({
      productId: item.productId,
      ...(item.variantId ? { variantId: item.variantId } : {}),
      quantity: item.quantity,
    }));

    const reservation = await this.productContract.reserveStockAtomic(
      stockReservationItems,
      'checkout_parent_order',
    );
    if (!reservation.reserved) {
      const failedProd = reservation.failedItem
        ? productMap.get(reservation.failedItem.productId)
        : undefined;
      const productLabel = failedProd?.name
        ? `"${failedProd.name}"`
        : 'yang dipilih';
      const userMessage =
        reservation.failedItem?.reason === 'PRODUCT_UNAVAILABLE'
          ? `Produk ${productLabel} sudah tidak tersedia atau dinonaktifkan.`
          : `Stok produk ${productLabel} tidak mencukupi untuk jumlah pesanan Anda.`;
      throw new ConflictAppException(
        userMessage,
        ErrorCode.UNPROCESSABLE_ENTITY,
        reservation.failedItem,
      );
    }

    // Eksekusi atomik database transaction untuk ParentOrder, SubOrders, Items, dan Voucher
    // Saga Compensating Rollback: kembalikan stok jika transaksi order gagal
    let parentOrder: Awaited<ReturnType<OrderPrismaService['parentOrder']['create']>>;
    try {
      parentOrder = await this.prisma.$transaction(async (tx) => {
        if (userVoucherToMark) {
          // [Zero-Trust Security] Anti-Double-Spending: pastikan voucher belum pernah digunakan
          const updatedVoucher = await tx.userVoucher.updateMany({
            where: { id: userVoucherToMark, isUsed: false },
            data: { isUsed: true },
          });
          if (updatedVoucher.count === 0) {
            throw new BadRequestException(
              'Voucher ini sudah digunakan atau tidak valid pada transaksi lain.',
            );
          }
        }

        const createdParent = await tx.parentOrder.create({
          data: {
            userId: createParentOrderDto.userId || 'anonymous',
            customerName: createParentOrderDto.customerName,
            customerEmail: createParentOrderDto.customerEmail,
            shippingAddressId: createParentOrderDto.shippingAddressId,
            shippingAddressStreet: createParentOrderDto.shippingAddressStreet,
            shippingAddressCity: createParentOrderDto.shippingAddressCity,
            shippingAddressProvince: createParentOrderDto.shippingAddressProvince,
            shippingAddressPostalCode:
              createParentOrderDto.shippingAddressPostalCode,
            shippingAddressPhone: createParentOrderDto.shippingAddressPhone,
            subtotal,
            totalShippingCost,
            totalAdminFee,
            discountAmount,
            voucherId,
            totalAmount,
            status: 'PENDING',
            paymentStatus: 'UNPAID',
          },
        });

        for (const [shopId, items] of itemsByShop.entries()) {
          const shopTotal = shopTotals.get(shopId)!;
          const shippingSelection = selectedShippingList.find(
            (s) => s.shopId === shopId,
          );

          await tx.subOrder.create({
            data: {
              parentOrderId: createdParent.id,
              shopId,
              userId: createParentOrderDto.userId!,
              subtotal: shopTotal.subtotal,
              shippingCost: shopTotal.shippingCost,
              adminFeePercent: dynamicAdminFeePercent,
              adminFeeAmount: shopTotal.adminFee,
              totalAmount: shopTotal.subtotal.plus(shopTotal.shippingCost),
              courierName: shippingSelection?.courierName,
              shippingEstimate: shippingSelection?.estimate,
              status: 'PENDING',
              paymentStatus: 'UNPAID',
              items: {
                create: items.map((item) => ({
                  productId: item.productId,
                  productName: item.productName,
                  productImage:
                    (item as any).productImage || (item as any).imageUrl || null,
                  price: new Decimal(item.price),
                  quantity: item.quantity,
                  subtotal: new Decimal(item.price).times(item.quantity),
                })),
              },
            },
          });
        }

        return createdParent;
      });
    } catch (txError) {
      await this.productContract
        .releaseStockAtomic(stockReservationItems, 'checkout_parent_order_rollback')
        .catch((releaseErr) => {
          this.logger.error(
            `[STOCK_ROLLBACK_FAILED] Failed to release reserved stock after order transaction error: ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`,
          );
        });
      throw txError;
    }

    // 1. Publish event 'parent_order.created' untuk notifikasi Buyer (stockReserved: true mencegah double-decrement)
    try {
      const fullOrder = await this.getParentOrderById(parentOrder.id);

      this.eventEmitter.emit('parent_order.created', {
        parentOrderId: parentOrder.id,
        stockReserved: true,
        userId: parentOrder.userId,
        customerName: createParentOrderDto.customerName,
        customerEmail: createParentOrderDto.customerEmail,
        shippingAddressStreet: createParentOrderDto.shippingAddressStreet,
        shippingAddressCity: createParentOrderDto.shippingAddressCity,
        totalAmount: totalAmount.toString(),
        subtotal: subtotal.toString(),
        totalShippingCost: totalShippingCost.toString(),
        discountAmount: discountAmount.toString(),
        subOrders: fullOrder.subOrders.map((so) => ({
          subOrderId: so.id,
          shopId: so.shopId,
          shopName: so.shopName,
          items: so.items.map((it) => ({
            productId: it.productId,
            productName: it.productName,
            quantity: it.quantity,
            price: Number(it.price),
          })),
          subtotal: so.subtotal.toString(),
          shippingCost: so.shippingCost.toString(),
          adminFee: so.adminFeeAmount?.toString() || '0',
        })),
        timestamp: new Date().toISOString(),
      });

      // 2. Publish event 'order.new_seller' ke masing-masing vendor yang produknya dipesan
      for (const so of fullOrder.subOrders) {
        this.eventEmitter.emit('order.new_seller', {
          subOrderId: so.id,
          parentOrderId: parentOrder.id,
          shopId: so.shopId,
          shopName: so.shopName,
          userId: so.shopId,
          customerName: createParentOrderDto.customerName,
          customerEmail: createParentOrderDto.customerEmail,
          items: so.items.map((it) => ({
            productId: it.productId,
            productName: it.productName,
            quantity: it.quantity,
            price: Number(it.price),
          })),
          subtotal: so.subtotal.toString(),
          shippingCost: so.shippingCost.toString(),
          courierName: so.courierName,
          shippingAddressCity: createParentOrderDto.shippingAddressCity,
          timestamp: new Date().toISOString(),
        });
      }
    } catch (err: any) {
      this.logger.warn(
        `Failed to publish Kafka events for order creation: ${err?.message}`,
      );
    }

    return this.getParentOrderById(parentOrder.id);
  }

  /**
   * Helper standar industri 2026: Batch resolution paralel untuk data Toko dan Katalog Produk
   * Mencegah N+1 waterfall query dan memastikan data gambar selalu akurat meskipun pada pesanan warisan.
   */
  private async enrichOrdersWithShopsAndProducts(
    formattedOrders: ParentOrderResponseDto[],
  ): Promise<void> {
    const allShopIds: string[] = [];
    const missingProductIds: string[] = [];
    const cancelledParentOrderIds: string[] = [];

    for (const order of formattedOrders) {
      if (
        order.subOrders?.some(
          (so) => so.status === 'CANCELLED' || so.refundInfo?.isRefundable,
        )
      ) {
        cancelledParentOrderIds.push(order.id);
      }
      if (order.subOrders) {
        for (const so of order.subOrders) {
          if (so.shopId) allShopIds.push(so.shopId);
          if (so.items) {
            for (const item of so.items) {
              if (!item.productImage && item.productId) {
                missingProductIds.push(item.productId);
              }
            }
          }
        }
      }
    }

    const [shopMap, productMap, paymentMap] = await Promise.all([
      allShopIds.length > 0
        ? this.vendorContract.getShopsDetailsBatch(allShopIds)
        : Promise.resolve(new Map()),
      missingProductIds.length > 0
        ? this.productContract.getProductsBatch(missingProductIds)
        : Promise.resolve(new Map()),
      cancelledParentOrderIds.length > 0 && this.paymentContract
        ? this.paymentContract.getPaymentsRefundSummaryByOrderIds(
            cancelledParentOrderIds,
          )
        : Promise.resolve(new Map()),
    ]);

    this.logger.debug(
      `Enriched ${formattedOrders.length} parent orders with ${shopMap.size} shops, ${productMap.size} products, and ${paymentMap.size} payment refund records`,
    );

    for (const order of formattedOrders) {
      if (order.subOrders) {
        const paySummary = paymentMap.get(order.id);
        for (const so of order.subOrders) {
          if (so.refundInfo && paySummary) {
            if (paySummary.paymentMethod) {
              so.refundInfo.paymentMethod = paySummary.paymentMethod;
            }
            if (paySummary.bankCode) {
              so.refundInfo.bankCode = paySummary.bankCode;
            }
            if (paySummary.destinationLabel) {
              so.refundInfo.destinationLabel = paySummary.destinationLabel;
            }
            if (paySummary.estimatedSla) {
              so.refundInfo.estimatedSla = paySummary.estimatedSla;
            }
            if (paySummary.refund) {
              so.refundInfo.transactionId =
                paySummary.refund.transactionId ||
                paySummary.refund.id ||
                so.refundInfo.transactionId;
              if (paySummary.refund.amount) {
                so.refundInfo.refundAmount = paySummary.refund.amount;
              }
              if (paySummary.refund.status) {
                so.refundInfo.refundStatus = paySummary.refund.status;
              }
              if (paySummary.refund.processedAt) {
                so.refundInfo.processedAt = paySummary.refund.processedAt;
              }
            }
          }
          if (so.shopId && shopMap.has(so.shopId)) {
            const shop = shopMap.get(so.shopId);
            so.shopName = shop?.name || `Toko ${so.shopId}`;
          }
          if (so.items) {
            for (const item of so.items) {
              if (
                !item.productImage &&
                item.productId &&
                productMap.has(item.productId)
              ) {
                const prod = productMap.get(item.productId);
                const resolvedImg =
                  prod?.imageUrl || prod?.images?.[0]?.url || null;
                item.productImage = resolvedImg;
                item.imageUrl = resolvedImg;
              }
            }
            so.productImages = so.items
              .map((i: any) => i.productImage || i.imageUrl)
              .filter(Boolean);
          }
        }
      }
      order.productImages = (order.subOrders || [])
        .flatMap((so: any) => so.productImages ?? [])
        .slice(0, 5);
    }
  }

  /**
   * Ambil ParentOrder beserta seluruh SubOrder dan item-itemnya.
   */
  async getParentOrderById(
    parentOrderId: string,
    requestingUser?: {
      id: string;
      roles?: string[];
      global_permissions?: string[];
    },
  ): Promise<ParentOrderResponseDto> {
    let parentOrder = await this.prisma.parentOrder.findUnique({
      where: { id: parentOrderId },
      include: { subOrders: { include: { items: true, parentOrder: true, dispute: true } } },
    });

    // Fallback: Jika ID yang dikirim merupakan SubOrder ID, cari ParentOrder induknya
    if (!parentOrder) {
      const subOrder = await this.prisma.subOrder.findUnique({
        where: { id: parentOrderId },
        select: { parentOrderId: true },
      });
      if (subOrder?.parentOrderId) {
        parentOrder = await this.prisma.parentOrder.findUnique({
          where: { id: subOrder.parentOrderId },
          include: {
            subOrders: { include: { items: true, parentOrder: true, dispute: true } },
          },
        });
      }
    }

    if (!parentOrder) {
      throw new NotFoundException('Pesanan tidak ditemukan');
    }

    if (requestingUser) {
      const isOwner = requestingUser.id === parentOrder.userId;
      const isAdmin =
        requestingUser.roles?.includes('admin') ||
        requestingUser.roles?.includes('superadmin') ||
        requestingUser.global_permissions?.includes('order:read_all') ||
        requestingUser.global_permissions?.includes('order:manage_all');
      if (!isOwner && !isAdmin) {
        throw new ForbiddenException(
          'Akses ditolak: Anda tidak memiliki izin untuk melihat pesanan ini',
        );
      }
    }

    const voucherMap = await this.getVouchersMap([parentOrder.voucherId]);
    const formatted = this.formatParentOrderResponse(parentOrder, undefined, voucherMap);
    await this.enrichOrdersWithShopsAndProducts([formatted]);
    return formatted;
  }

  /**
   * Ambil daftar ParentOrder milik user tertentu dengan pagination, filter status, search, dan sorting (Standar Industri 2026).
   */
  async getUserOrders(userId: string, options?: GetUserOrdersOptions) {
    const page = Math.max(1, options?.page ?? 1);
    const limit = Math.min(Math.max(1, options?.limit ?? 10), 50);
    const skip = (page - 1) * limit;

    const where: Prisma.ParentOrderWhereInput = { userId };

    if (options?.status && options.status !== 'ALL') {
      const statusUpper = options.status.toUpperCase();
      if (statusUpper === 'PENDING') {
        where.subOrders = {
          some: {
            status: 'PENDING',
          },
        };
      } else if (statusUpper === 'PROCESSING') {
        where.subOrders = {
          some: {
            status: { in: ['PAID', 'PROCESSING', 'PACKED'] },
          },
        };
      } else if (statusUpper === 'SHIPPED') {
        where.subOrders = {
          some: {
            status: 'SHIPPED',
          },
        };
      } else if (statusUpper === 'DELIVERED') {
        where.subOrders = {
          some: {
            status: 'DELIVERED',
          },
        };
      } else if (statusUpper === 'COMPLETED') {
        where.subOrders = {
          some: {
            status: 'COMPLETED',
          },
        };
      } else if (statusUpper === 'CANCELLED') {
        where.subOrders = {
          some: {
            status: { in: ['CANCELLED', 'RETURNED'] },
          },
        };
      } else {
        where.status = options.status as any;
      }
    }

    if (options?.startDate || options?.endDate) {
      where.createdAt = {
        ...(options.startDate
          ? { gte: this.normalizeReportDate(options.startDate, false) }
          : {}),
        ...(options.endDate
          ? { lte: this.normalizeReportDate(options.endDate, true) }
          : {}),
      };
    }

    const search = options?.search?.trim();
    if (search) {
      where.OR = [
        { id: { contains: search, mode: 'insensitive' } },
        {
          subOrders: {
            some: {
              OR: [
                { id: { contains: search, mode: 'insensitive' } },
                { trackingNumber: { contains: search, mode: 'insensitive' } },
                { courierName: { contains: search, mode: 'insensitive' } },
                {
                  items: {
                    some: {
                      productName: { contains: search, mode: 'insensitive' },
                    },
                  },
                },
              ],
            },
          },
        },
      ];
    }

    const baseCountWhere: Prisma.ParentOrderWhereInput = { ...where };
    delete baseCountWhere.status;
    delete baseCountWhere.subOrders;

    const sortFields = {
      id: 'id',
      totalAmount: 'totalAmount',
      createdAt: 'createdAt',
    } as const;
    const sortBy =
      options?.sortBy && options.sortBy in sortFields
        ? (options.sortBy as keyof typeof sortFields)
        : 'createdAt';
    const sortOrder = options?.sortOrder === 'asc' ? 'asc' : 'desc';

    const countForStatus = (status: string): Prisma.ParentOrderWhereInput => {
      if (status === 'PENDING')
        return {
          ...baseCountWhere,
          subOrders: { some: { status: 'PENDING' } },
        };
      if (status === 'PROCESSING')
        return {
          ...baseCountWhere,
          subOrders: { some: { status: { in: ['PAID', 'PROCESSING', 'PACKED'] } } },
        };
      if (status === 'SHIPPED')
        return { ...baseCountWhere, subOrders: { some: { status: 'SHIPPED' } } };
      if (status === 'DELIVERED')
        return { ...baseCountWhere, subOrders: { some: { status: 'DELIVERED' } } };
      if (status === 'COMPLETED')
        return { ...baseCountWhere, subOrders: { some: { status: 'COMPLETED' } } };
      if (status === 'CANCELLED')
        return {
          ...baseCountWhere,
          subOrders: { some: { status: { in: ['CANCELLED', 'RETURNED'] } } },
        };
      return baseCountWhere;
    };

    const [
      parentOrders,
      total,
      countAll,
      countPending,
      countProcessing,
      countShipped,
      countDelivered,
      countCompleted,
      countCancelled,
    ] = await Promise.all([
      this.prisma.parentOrder.findMany({
        where,
        skip,
        take: limit,
        include: {
          subOrders: {
            include: {
              items: true,
              parentOrder: true,
              dispute: true,
            },
          },
        },
        orderBy: { [sortFields[sortBy]]: sortOrder },
      }),
      this.prisma.parentOrder.count({ where }),
      this.prisma.parentOrder.count({ where: baseCountWhere }),
      this.prisma.parentOrder.count({ where: countForStatus('PENDING') }),
      this.prisma.parentOrder.count({ where: countForStatus('PROCESSING') }),
      this.prisma.parentOrder.count({ where: countForStatus('SHIPPED') }),
      this.prisma.parentOrder.count({ where: countForStatus('DELIVERED') }),
      this.prisma.parentOrder.count({ where: countForStatus('COMPLETED') }),
      this.prisma.parentOrder.count({ where: countForStatus('CANCELLED') }),
    ]);

    const voucherIds = parentOrders.map((o: any) => o.voucherId).filter(Boolean);
    const voucherMap = await this.getVouchersMap(voucherIds);

    const formattedOrders = parentOrders.map((order) =>
      this.formatParentOrderResponse(order, undefined, voucherMap),
    );
    await this.enrichOrdersWithShopsAndProducts(formattedOrders);

    return {
      data: formattedOrders,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
        hasPrev: page > 1,
        statusCounts: {
          all: countAll,
          pending: countPending,
          processing: countProcessing,
          shipped: countShipped,
          delivered: countDelivered,
          completed: countCompleted,
          cancelled: countCancelled,
        },
      },
    };
  }

  /**
   * Ambil semua ParentOrder untuk admin (Platform).
   */
  async getAllParentOrders(options: GetAllParentOrdersOptions) {
    const page = options.page ?? 1;
    const limit = Math.min(options.limit ?? 20, 100);
    const skip = (page - 1) * limit;
    const where: Prisma.ParentOrderWhereInput = {};

    if (options.status && options.status !== 'ALL') {
      if (options.status === 'SHIPPED' || options.status === 'DELIVERED') {
        where.subOrders = {
          some: {
            status: options.status,
          },
        };
      } else {
        where.status = options.status as Prisma.EnumParentOrderStatusFilter['equals'];
      }
    }
    if (options.startDate || options.endDate) {
      where.createdAt = {
        ...(options.startDate
          ? { gte: this.normalizeReportDate(options.startDate, false) }
          : {}),
        ...(options.endDate
          ? { lte: this.normalizeReportDate(options.endDate, true) }
          : {}),
      };
    }
    const search = options.search?.trim();
    if (search) {
      where.OR = [
        { id: { contains: search, mode: 'insensitive' } },
        { customerName: { contains: search, mode: 'insensitive' } },
        { customerEmail: { contains: search, mode: 'insensitive' } },
        {
          subOrders: {
            some: {
              trackingNumber: { contains: search, mode: 'insensitive' },
            },
          },
        },
        {
          subOrders: {
            some: {
              items: {
                some: {
                  productName: { contains: search, mode: 'insensitive' },
                },
              },
            },
          },
        },
      ];
    }

    const baseCountWhere: Prisma.ParentOrderWhereInput = { ...where };
    delete baseCountWhere.status;
    delete baseCountWhere.subOrders;

    const sortFields = {
      id: 'id',
      totalAmount: 'totalAmount',
      customerName: 'customerName',
      status: 'status',
      createdAt: 'createdAt',
    } as const;
    const sortBy =
      options.sortBy && options.sortBy in sortFields
        ? (options.sortBy as keyof typeof sortFields)
        : 'createdAt';
    const sortOrder = options.sortOrder === 'asc' ? 'asc' : 'desc';

    const countForStatus = (status: string): Prisma.ParentOrderWhereInput =>
      status === 'SHIPPED' || status === 'DELIVERED'
        ? { ...baseCountWhere, subOrders: { some: { status } } }
        : {
            ...baseCountWhere,
            status: status as Prisma.EnumParentOrderStatusFilter['equals'],
          };

    const [
      orders,
      total,
      countAll,
      countPending,
      countPaid,
      countProcessing,
      countShipped,
      countDelivered,
      countCompleted,
      countCancelled,
      countReturned,
      gmvAggregate,
    ] = await Promise.all([
      this.prisma.parentOrder.findMany({
        where,
        skip,
        take: limit,
        include: { subOrders: { include: { items: true, parentOrder: true, dispute: true } } },
        orderBy: { [sortFields[sortBy]]: sortOrder },
      }),
      this.prisma.parentOrder.count({ where }),
      this.prisma.parentOrder.count({ where: baseCountWhere }),
      this.prisma.parentOrder.count({ where: countForStatus('PENDING') }),
      this.prisma.parentOrder.count({ where: countForStatus('PAID') }),
      this.prisma.parentOrder.count({ where: countForStatus('PROCESSING') }),
      this.prisma.parentOrder.count({ where: countForStatus('SHIPPED') }),
      this.prisma.parentOrder.count({ where: countForStatus('DELIVERED') }),
      this.prisma.parentOrder.count({ where: countForStatus('COMPLETED') }),
      this.prisma.parentOrder.count({ where: countForStatus('CANCELLED') }),
      this.prisma.parentOrder.count({ where: countForStatus('RETURNED') }),
      this.prisma.parentOrder.aggregate({
        where: {
          ...baseCountWhere,
          status: { in: ['PAID', 'PROCESSING', 'COMPLETED'] },
        },
        _sum: { totalAmount: true },
      }),
    ]);

    const voucherIds = orders.map((o: any) => o.voucherId).filter(Boolean);
    const voucherMap = await this.getVouchersMap(voucherIds);

    const formattedOrders = orders.map((order) =>
      this.formatParentOrderResponse(order, undefined, voucherMap),
    );
    await this.enrichOrdersWithShopsAndProducts(formattedOrders);

    return {
      data: formattedOrders,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
        hasPrev: page > 1,
        statusCounts: {
          all: countAll,
          pending: countPending,
          paid: countPaid,
          processing: countProcessing,
          shipped: countShipped,
          delivered: countDelivered,
          completed: countCompleted,
          cancelled: countCancelled,
          returned: countReturned,
        },
        totalGmv: Number(gmvAggregate._sum.totalAmount ?? 0),
      },
    };
  }

  /**
   * Ambil stats dashboard untuk admin (Standar Industri E-Commerce 2026: Shopee & Tokopedia Parity).
   * Menghitung metrik berbasis Sub-Order (Single Source of Truth Multi-Vendor)
   * sehingga konsisten 1-to-1 dengan Laporan Analitik Keuangan Agregat Platform.
   */
  async getPlatformDashboardStats() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      validSubOrdersAgg,
      completedSubOrdersAgg,
      escrowSubOrdersAgg,
      cancelledSubOrdersAgg,
      todaySubOrdersAgg,
      totalUsers,
      totalShops,
    ] = await Promise.all([
      // 1. Total GMV Sah (Non-Cancelled & Paid) -> Gross COMPLETED + ESCROW
      this.prisma.subOrder.aggregate({
        where: {
          paymentStatus: 'PAID',
          status: { notIn: ['CANCELLED', 'RETURNED'] },
        },
        _sum: { subtotal: true, shippingCost: true, adminFeeAmount: true },
        _count: { id: true },
      }),
      // 2. Omset Kotor Selesai (Completed Gross) -> 100% klop dengan Card 1 Laporan Analitik
      this.prisma.subOrder.aggregate({
        where: {
          paymentStatus: 'PAID',
          status: 'COMPLETED',
        },
        _sum: { subtotal: true, shippingCost: true, adminFeeAmount: true },
        _count: { id: true },
      }),
      // 3. Dana Tertahan di Escrow Platform (Paid s.d. Delivered + Dispute Berjalan) -> 100% klop dengan Banner Escrow
      this.prisma.subOrder.aggregate({
        where: {
          paymentStatus: 'PAID',
          status: {
            in: [
              'PAID',
              'PROCESSING',
              'PACKED',
              'SHIPPED',
              'DELIVERED',
              'RETURN_REQUESTED',
              'RETURN_APPROVED',
              'RETURN_SHIPPED',
              'DISPUTE_IN_MEDIATION',
            ],
          },
        },
        _sum: { subtotal: true, shippingCost: true, adminFeeAmount: true },
        _count: { id: true },
      }),
      // 4. Pesanan Dibatalkan / Retur (Dikeluarkan dari GMV Sah, ditampilkan terisolasi)
      this.prisma.subOrder.aggregate({
        where: {
          status: { in: ['CANCELLED', 'RETURNED'] },
        },
        _sum: { subtotal: true, shippingCost: true },
        _count: { id: true },
      }),
      // 5. Transaksi Hari Ini (Non-Cancelled & Paid)
      this.prisma.subOrder.aggregate({
        where: {
          createdAt: { gte: today },
          paymentStatus: 'PAID',
          status: { notIn: ['CANCELLED', 'RETURNED'] },
        },
        _sum: { subtotal: true, shippingCost: true },
        _count: { id: true },
      }),
      this.userContract.countUsers ? this.userContract.countUsers() : Promise.resolve(0),
      this.vendorContract.countShops ? this.vendorContract.countShops() : Promise.resolve(0),
    ]);

    const completedGross =
      Number(completedSubOrdersAgg?._sum?.subtotal || 0) +
      Number(completedSubOrdersAgg?._sum?.shippingCost || 0);
    const escrowGross =
      Number(escrowSubOrdersAgg?._sum?.subtotal || 0) +
      Number(escrowSubOrdersAgg?._sum?.shippingCost || 0);
    const totalValidGMV =
      Number(validSubOrdersAgg?._sum?.subtotal || 0) +
      Number(validSubOrdersAgg?._sum?.shippingCost || 0);
    const cancelledGross =
      Number(cancelledSubOrdersAgg?._sum?.subtotal || 0) +
      Number(cancelledSubOrdersAgg?._sum?.shippingCost || 0);

    const platformRevenue = Number(validSubOrdersAgg?._sum?.adminFeeAmount || 0);
    const completedCommission = Number(completedSubOrdersAgg?._sum?.adminFeeAmount || 0);
    const escrowCommission = Number(escrowSubOrdersAgg?._sum?.adminFeeAmount || 0);

    const todayGross =
      Number(todaySubOrdersAgg?._sum?.subtotal || 0) +
      Number(todaySubOrdersAgg?._sum?.shippingCost || 0);

    return {
      totalGMV: totalValidGMV,
      completedGMV: completedGross,
      escrowGMV: escrowGross,
      cancelledGMV: cancelledGross,
      platformRevenue: platformRevenue,
      completedCommission: completedCommission,
      escrowCommission: escrowCommission,
      totalUsers: totalUsers,
      totalShops: totalShops,
      todayOrders: todaySubOrdersAgg._count.id || 0,
      todayRevenue: todayGross,
    };
  }

  async getPlatformSalesChart(period: string) {
    const days = parseInt(period) || 14;
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days + 1);
    startDate.setHours(0, 0, 0, 0);

    // Single Source of Truth: Gunakan sub_orders non-batal agar tidak ada inflasi dari pesanan batal
    const subOrders = await this.prisma.subOrder.findMany({
      where: {
        paymentStatus: 'PAID',
        status: { notIn: ['CANCELLED', 'RETURNED'] },
        createdAt: { gte: startDate },
      },
      select: { createdAt: true, subtotal: true, shippingCost: true },
    });

    const dailySales: Record<string, number> = {};
    for (let i = 0; i < days; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      const dayStr = d.toLocaleDateString('en-US', { day: '2-digit', month: 'short' });
      dailySales[dayStr] = 0;
    }

    for (const so of subOrders) {
      const dayStr = so.createdAt.toLocaleDateString('en-US', { day: '2-digit', month: 'short' });
      if (dailySales[dayStr] !== undefined) {
        dailySales[dayStr] += Number(so.subtotal || 0) + Number(so.shippingCost || 0);
      }
    }

    return Object.entries(dailySales).map(([date, revenue]) => ({ date, revenue }));
  }

  async getPlatformOrderStatusDistribution() {
    const counts = await this.prisma.subOrder.groupBy({
      by: ['status'],
      _count: { id: true },
    });

    return counts.map((c) => ({
      type: c.status.charAt(0) + c.status.slice(1).toLowerCase(),
      value: c._count.id,
    }));
  }

  /**
   * Ambil stats dashboard untuk vendor.
   * Mengembalikan metrik yang terstandarisasi sesuai E-Commerce 2026 (Shopee/Tokopedia):
   * - totalRevenue: Penghasilan Bersih (netPayoutAmount) dari pesanan COMPLETED (sinkron 100% dengan Total Penghasilan di Dompet)
   * - grossRevenue: Omset Kotor (totalAmount) dari pesanan COMPLETED
   * - totalAdminFee: Total potongan komisi platform dari pesanan COMPLETED
   * - escrowRevenue: Estimasi Penghasilan Bersih dari pesanan aktif yang sedang berjalan (PAID..DELIVERED)
   */
  async getVendorDashboardStats(shopId: string) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const activePaidStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
      'COMPLETED',
    ] as const;

    const escrowStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
    ] as const;

    const [todayOrdersAgg, completedOrdersAgg, escrowOrdersAgg, productsCount] =
      await Promise.all([
        this.prisma.subOrder.aggregate({
          where: {
            shopId,
            createdAt: { gte: today },
            paymentStatus: 'PAID',
            status: { in: [...activePaidStatuses] },
          },
          _sum: {
            subtotal: true,
            shippingCost: true,
            totalAmount: true,
            adminFeeAmount: true,
          },
          _count: { id: true },
        }),
        this.prisma.subOrder.aggregate({
          where: {
            shopId,
            status: 'COMPLETED',
          },
          _sum: {
            subtotal: true,
            shippingCost: true,
            totalAmount: true,
            adminFeeAmount: true,
          },
          _count: { id: true },
        }),
        this.prisma.subOrder.aggregate({
          where: {
            shopId,
            status: { in: [...escrowStatuses] },
          },
          _sum: {
            subtotal: true,
            shippingCost: true,
            totalAmount: true,
            adminFeeAmount: true,
          },
          _count: { id: true },
        }),
        this.productContract.countProductsByVendor
          ? this.productContract.countProductsByVendor(shopId)
          : Promise.resolve(0),
      ]);

    const todaySubtotal = Number(todayOrdersAgg._sum.subtotal || 0);
    const todayShipping = Number(todayOrdersAgg._sum.shippingCost || 0);
    const todayAdminFee = Number(todayOrdersAgg._sum.adminFeeAmount || 0);
    const todayNetRevenue = Number(
      (todaySubtotal + todayShipping - todayAdminFee).toFixed(2),
    );

    const completedSubtotal = Number(completedOrdersAgg._sum.subtotal || 0);
    const completedShipping = Number(completedOrdersAgg._sum.shippingCost || 0);
    const completedGross = Number(
      completedOrdersAgg._sum.totalAmount ||
        completedSubtotal + completedShipping,
    );
    const completedAdminFee = Number(
      completedOrdersAgg._sum.adminFeeAmount || 0,
    );
    const completedNetRevenue = Number(
      (completedSubtotal + completedShipping - completedAdminFee).toFixed(2),
    );

    const escrowSubtotal = Number(escrowOrdersAgg._sum.subtotal || 0);
    const escrowShipping = Number(escrowOrdersAgg._sum.shippingCost || 0);
    const escrowAdminFee = Number(escrowOrdersAgg._sum.adminFeeAmount || 0);
    const escrowNetRevenue = Number(
      (escrowSubtotal + escrowShipping - escrowAdminFee).toFixed(2),
    );

    const completedOrdersCount = completedOrdersAgg._count.id || 0;
    const escrowOrdersCount = escrowOrdersAgg._count.id || 0;

    return {
      todayRevenue: todayNetRevenue,
      todayGrossRevenue: Number(todayOrdersAgg._sum.totalAmount || 0),
      todayOrders: todayOrdersAgg._count.id || 0,
      totalRevenue: completedNetRevenue,
      grossRevenue: completedGross,
      totalAdminFee: completedAdminFee,
      escrowRevenue: escrowNetRevenue,
      escrowOrders: escrowOrdersCount,
      completedOrders: completedOrdersCount,
      totalOrders: completedOrdersCount + escrowOrdersCount,
      productsCount: productsCount,
    };
  }

  async getVendorSalesChart(
    shopId: string,
    period: string,
    startDate?: string,
    endDate?: string,
  ) {
    const days = parseInt(period) || 7;
    const start = startDate
      ? this.normalizeReportDate(startDate, false)
      : new Date();
    if (!startDate) {
      start.setDate(start.getDate() - days + 1);
      start.setHours(0, 0, 0, 0);
    }
    const end = endDate ? this.normalizeReportDate(endDate, true) : new Date();

    const orders = await this.prisma.subOrder.findMany({
      where: {
        shopId,
        status: {
          in: [
            'PAID',
            'PROCESSING',
            'PACKED',
            'SHIPPED',
            'DELIVERED',
            'COMPLETED',
          ],
        },
        createdAt: { gte: start, lte: end },
      },
      select: {
        createdAt: true,
        status: true,
        subtotal: true,
        shippingCost: true,
        totalAmount: true,
        adminFeeAmount: true,
      },
    });

    // Initialize daily sales mapping
    const dailySales: Record<string, { net: number; gross: number }> = {};
    const chartDays =
      startDate && endDate
        ? Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1
        : days;
    for (let i = 0; i < chartDays; i++) {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      const dayStr = d.toLocaleDateString('en-US', { day: '2-digit', month: 'short' });
      dailySales[dayStr] = { net: 0, gross: 0 };
    }

    // Aggregate orders by day (netPayoutAmount & gross totalAmount)
    for (const order of orders) {
      const dayStr = order.createdAt.toLocaleDateString('en-US', { day: '2-digit', month: 'short' });
      if (dailySales[dayStr] !== undefined) {
        const subtotal = Number(order.subtotal || 0);
        const shipping = Number(order.shippingCost || 0);
        const adminFee = Number(order.adminFeeAmount || 0);
        const net = subtotal + shipping - adminFee;
        const gross = Number(order.totalAmount || subtotal + shipping);
        dailySales[dayStr].net += net;
        dailySales[dayStr].gross += gross;
      }
    }

    // Map to array format expected by chart
    return Object.entries(dailySales).map(([day, val]) => ({
      day,
      total: Number(val.net.toFixed(2)),
      grossTotal: Number(val.gross.toFixed(2)),
    }));
  }

  /**
   * Ambil kategori produk milik vendor untuk filter laporan
   */
  async getVendorCategories(shopId: string) {
    if (!this.productContract?.getVendorCategories) {
      return [];
    }
    return this.productContract.getVendorCategories(shopId);
  }

  /**
   * Ambil laporan produk terlaris vendor berdasarkan filter waktu dan/atau kategori.
   * Hanya menghitung produk milik vendor bersangkutan (Zero-Trust Scoping).
   */
  async getVendorTopProducts(shopId: string, query: VendorTopProductsQueryDto) {
    const page = Number(query.page) > 0 ? Number(query.page) : 1;
    const limit =
      Number(query.limit) > 0 ? Math.min(Number(query.limit), 100) : 10;
    const skip = (page - 1) * limit;

    // 1. Resolusi rentang tanggal
    let start: Date | undefined;
    let end: Date | undefined;

    if (query.startDate || query.endDate) {
      start = query.startDate
        ? this.normalizeReportDate(query.startDate, false)
        : undefined;
      end = query.endDate
        ? this.normalizeReportDate(query.endDate, true)
        : undefined;
    } else if (query.period === '7d') {
      start = new Date();
      start.setDate(start.getDate() - 6);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    } else if (query.period === '30d') {
      start = new Date();
      start.setDate(start.getDate() - 29);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    } else if (query.period === 'this_month') {
      const now = new Date();
      start = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
      );
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    } else if (query.period === 'all') {
      start = undefined;
      end = undefined;
    } else {
      // Default: 30 hari terakhir
      start = new Date();
      start.setDate(start.getDate() - 29);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    }

    // 2. Resolusi filter kategori via Product Contract
    let categoryProductIds: string[] | undefined;
    if (query.categoryId) {
      if (this.productContract?.getProductIdsByVendorAndCategory) {
        categoryProductIds =
          await this.productContract.getProductIdsByVendorAndCategory(
            shopId,
            query.categoryId,
          );
      } else {
        categoryProductIds = [];
      }

      // Jika kategori dipilih tapi vendor tidak memiliki produk pada kategori tersebut
      if (categoryProductIds.length === 0) {
        return {
          data: [],
          summary: {
            totalUnitsSold: 0,
            totalRevenue: 0,
            uniqueProductsCount: 0,
          },
          meta: createPaginationMeta(0, page, limit),
        };
      }
    }

    // 3. Bangun kondisi SQL agregasi dengan isolasi ketat shopId vendor
    const validStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
      'COMPLETED',
    ];

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`so."shopId" = ${shopId}`,
      Prisma.sql`so."status" IN (${Prisma.join(validStatuses)})`,
    ];

    if (start) {
      sqlConditions.push(Prisma.sql`so."createdAt" >= ${start}`);
    }
    if (end) {
      sqlConditions.push(Prisma.sql`so."createdAt" <= ${end}`);
    }
    if (categoryProductIds && categoryProductIds.length > 0) {
      sqlConditions.push(
        Prisma.sql`soi."productId" IN (${Prisma.join(categoryProductIds)})`,
      );
    }
    if (query.search?.trim()) {
      sqlConditions.push(
        Prisma.sql`soi."productName" ILIKE ${'%' + query.search.trim() + '%'}`,
      );
    }

    const whereSql = Prisma.join(sqlConditions, ' AND ');

    // 4. Pengurutan agregat
    const sortColumns: Record<string, string> = {
      totalSold: 'SUM(soi."quantity")',
      totalRevenue: 'SUM(soi."subtotal")',
      totalOrders: 'COUNT(DISTINCT so."id")',
    };
    const orderExpr = Prisma.raw(
      sortColumns[query.sortBy ?? 'totalSold'] ?? 'SUM(soi."quantity")',
    );
    const dirExpr = Prisma.raw(query.sortOrder === 'asc' ? 'ASC' : 'DESC');

    // 5. Eksekusi query agregasi halaman & query total ringkasan secara paralel
    const [rows, summaryRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          productId: string;
          productName: string;
          productImage: string | null;
          totalSold: number;
          totalRevenue: Prisma.Decimal;
          estimatedCommission: Prisma.Decimal;
          totalOrders: number;
          averagePrice: Prisma.Decimal;
        }>
      >(Prisma.sql`
        SELECT
          soi."productId",
          MAX(soi."productName") AS "productName",
          MAX(soi."productImage") AS "productImage",
          SUM(soi."quantity")::int AS "totalSold",
          SUM(soi."subtotal")::numeric AS "totalRevenue",
          COALESCE(SUM(CASE WHEN so."subtotal" > 0 THEN (soi."subtotal" / so."subtotal") * so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "estimatedCommission",
          COUNT(DISTINCT so."id")::int AS "totalOrders",
          ROUND(AVG(soi."price"), 2)::numeric AS "averagePrice"
        FROM "sub_order_items" soi
        JOIN "sub_orders" so ON so."id" = soi."subOrderId"
        WHERE ${whereSql}
        GROUP BY soi."productId"
        ORDER BY ${orderExpr} ${dirExpr}, soi."productId" ASC
        LIMIT ${limit} OFFSET ${skip}
      `),
      this.prisma.$queryRaw<
        Array<{
          uniqueProductsCount: number;
          totalUnitsSold: number;
          totalRevenue: Prisma.Decimal;
          totalCommission: Prisma.Decimal;
        }>
      >(Prisma.sql`
        SELECT
          COUNT(DISTINCT soi."productId")::int AS "uniqueProductsCount",
          COALESCE(SUM(soi."quantity"), 0)::int AS "totalUnitsSold",
          COALESCE(SUM(soi."subtotal"), 0)::numeric AS "totalRevenue",
          COALESCE(SUM(CASE WHEN so."subtotal" > 0 THEN (soi."subtotal" / so."subtotal") * so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "totalCommission"
        FROM "sub_order_items" soi
        JOIN "sub_orders" so ON so."id" = soi."subOrderId"
        WHERE ${whereSql}
      `),
    ]);

    const summaryData = summaryRows[0] || {
      uniqueProductsCount: 0,
      totalUnitsSold: 0,
      totalRevenue: new Prisma.Decimal(0),
      totalCommission: new Prisma.Decimal(0),
    };

    const total = Number(summaryData.uniqueProductsCount || 0);
    const totalShopRev = Number(summaryData.totalRevenue || 0);

    // 6. Batch hydration metadata produk terkini (stok, status, kategori lengkap)
    const productIds = rows.map((r) => r.productId);
    const productMap =
      productIds.length > 0 && this.productContract?.getProductsBatch
        ? await this.productContract.getProductsBatch(productIds)
        : new Map();

    const data = rows.map((row, index) => {
      const product = productMap.get(row.productId);
      const grossRev = Number(row.totalRevenue || 0);
      const comm = Number(row.estimatedCommission || 0);
      const netRev = Math.max(0, grossRev - comm);
      const share = totalShopRev > 0 ? Number(((grossRev / totalShopRev) * 100).toFixed(1)) : 0;

      return {
        rank: skip + index + 1,
        productId: row.productId,
        productName: product?.name || row.productName || 'Produk',
        productImage:
          product?.images?.[0]?.url ||
          row.productImage ||
          null,
        slug: product?.slug || undefined,
        category: {
          id: product?.category?.id || '',
          name: product?.category?.name || 'Kategori Umum',
        },
        currentPrice: Number(product?.price ?? row.averagePrice ?? 0),
        currentStock: Number(product?.stock ?? 0),
        isActive: Boolean(product?.isActive ?? true),
        totalSold: Number(row.totalSold || 0),
        grossRevenue: grossRev,
        totalRevenue: grossRev, // Backward compatibility
        estimatedCommission: comm,
        netRevenue: netRev,
        revenueSharePercent: share,
        totalOrders: Number(row.totalOrders || 0),
        averagePrice: Number(row.averagePrice || 0),
      };
    });

    return {
      data,
      summary: {
        totalUnitsSold: Number(summaryData.totalUnitsSold || 0),
        totalRevenue: totalShopRev,
        totalGrossRevenue: totalShopRev,
        totalCommission: Number((summaryData as any).totalCommission || 0),
        totalNetRevenue: Math.max(0, totalShopRev - Number((summaryData as any).totalCommission || 0)),
        uniqueProductsCount: total,
      },
      meta: createPaginationMeta(total, page, limit),
    };
  }

  /**
   * Ekspor data Produk Terlaris ke format Excel (.xlsx) atau CSV
   * Mendukung selectedIds (hanya item terpilih), filtering tanggal & kategori,
   * serta header judul formal dan subtitle detail filter standar e-commerce 2026.
   */
  async exportVendorTopProducts(
    shopId: string,
    dto: ExportReportRequestDto,
  ): Promise<GeneratedReportResult> {
    // 1. Resolusi rentang tanggal laporan
    let start: Date | undefined;
    let end: Date | undefined;
    let periodLabel = '30 Hari Terakhir';

    if (dto.startDate || dto.endDate) {
      start = dto.startDate
        ? this.normalizeReportDate(dto.startDate, false)
        : undefined;
      end = dto.endDate
        ? this.normalizeReportDate(dto.endDate, true)
        : undefined;
      periodLabel = `${dto.startDate || 'Awal'} s/d ${dto.endDate || 'Sekarang'}`;
    } else if (dto.period === '7d') {
      start = new Date();
      start.setDate(start.getDate() - 6);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
      periodLabel = '7 Hari Terakhir';
    } else if (dto.period === '30d') {
      start = new Date();
      start.setDate(start.getDate() - 29);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
      periodLabel = '30 Hari Terakhir';
    } else if (dto.period === 'this_month') {
      const now = new Date();
      start = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
      );
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
      periodLabel = `Bulan Ini (${now.toLocaleString('id-ID', { month: 'long', year: 'numeric' })})`;
    } else if (dto.period === 'all') {
      start = undefined;
      end = undefined;
      periodLabel = 'Semua Waktu';
    } else {
      start = new Date();
      start.setDate(start.getDate() - 29);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
      periodLabel = '30 Hari Terakhir';
    }

    // 2. Resolusi filter kategori via Product Contract
    let categoryProductIds: string[] | undefined;
    let categoryLabel = 'Semua Kategori';
    if (dto.categoryId) {
      if (this.productContract?.getProductIdsByVendorAndCategory) {
        categoryProductIds =
          await this.productContract.getProductIdsByVendorAndCategory(
            shopId,
            dto.categoryId,
          );
      } else {
        categoryProductIds = [];
      }
      categoryLabel = `Kategori ID: ${dto.categoryId}`;
    }

    // 3. Bangun kondisi SQL agregasi dengan isolasi ketat shopId vendor
    const validStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
      'COMPLETED',
    ];

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`so."shopId" = ${shopId}`,
      Prisma.sql`so."status" IN (${Prisma.join(validStatuses)})`,
    ];

    if (start) {
      sqlConditions.push(Prisma.sql`so."createdAt" >= ${start}`);
    }
    if (end) {
      sqlConditions.push(Prisma.sql`so."createdAt" <= ${end}`);
    }
    if (categoryProductIds && categoryProductIds.length > 0) {
      sqlConditions.push(
        Prisma.sql`soi."productId" IN (${Prisma.join(categoryProductIds)})`,
      );
    } else if (dto.categoryId && (!categoryProductIds || categoryProductIds.length === 0)) {
      sqlConditions.push(Prisma.sql`1=0`);
    }

    if (dto.search?.trim()) {
      sqlConditions.push(
        Prisma.sql`soi."productName" ILIKE ${'%' + dto.search.trim() + '%'}`,
      );
    }

    // 4. Filter selectedIds jika user memilih baris data tertentu
    const hasSelection = Array.isArray(dto.selectedIds) && dto.selectedIds.length > 0;
    if (hasSelection) {
      sqlConditions.push(
        Prisma.sql`soi."productId" IN (${Prisma.join(dto.selectedIds!)})`,
      );
    }

    const whereSql = Prisma.join(sqlConditions, ' AND ');

    // 5. Pengurutan agregat
    const sortColumns: Record<string, string> = {
      totalSold: 'SUM(soi."quantity")',
      totalRevenue: 'SUM(soi."subtotal")',
      totalOrders: 'COUNT(DISTINCT so."id")',
    };
    const orderExpr = Prisma.raw(
      sortColumns[dto.sortBy ?? 'totalSold'] ?? 'SUM(soi."quantity")',
    );
    const dirExpr = Prisma.raw(dto.sortOrder === 'asc' ? 'ASC' : 'DESC');

    // 6. Eksekusi query agregasi
    const rows = await this.prisma.$queryRaw<
      Array<{
        productId: string;
        productName: string;
        totalSold: number;
        totalRevenue: Prisma.Decimal;
        estimatedCommission: Prisma.Decimal;
        totalOrders: number;
        averagePrice: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT
        soi."productId",
        MAX(soi."productName") AS "productName",
        SUM(soi."quantity")::int AS "totalSold",
        SUM(soi."subtotal")::numeric AS "totalRevenue",
        COALESCE(SUM(CASE WHEN so."subtotal" > 0 THEN (soi."subtotal" / so."subtotal") * so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "estimatedCommission",
        COUNT(DISTINCT so."id")::int AS "totalOrders",
        ROUND(AVG(soi."price"), 2)::numeric AS "averagePrice"
      FROM "sub_order_items" soi
      JOIN "sub_orders" so ON so."id" = soi."subOrderId"
      WHERE ${whereSql}
      GROUP BY soi."productId"
      ORDER BY ${orderExpr} ${dirExpr}, soi."productId" ASC
      LIMIT 5000
    `);

    // 7. Batch hydration metadata produk terkini
    const productIds = rows.map((r) => r.productId);
    const productMap =
      productIds.length > 0 && this.productContract?.getProductsBatch
        ? await this.productContract.getProductsBatch(productIds)
        : new Map();

    const formattedData = rows.map((row, index) => {
      const product = productMap.get(row.productId);
      const grossRev = Number(row.totalRevenue || 0);
      const comm = Number(row.estimatedCommission || 0);
      const netRev = Math.max(0, grossRev - comm);

      return {
        rank: index + 1,
        productId: row.productId,
        productName: product?.name || row.productName || 'Produk',
        categoryName: product?.category?.name || 'Kategori Umum',
        currentPrice: Number(product?.price ?? row.averagePrice ?? 0),
        currentStock: Number(product?.stock ?? 0),
        status: product?.isActive ? 'Aktif' : 'Nonaktif',
        totalSold: Number(row.totalSold || 0),
        totalRevenue: grossRev,
        estimatedCommission: comm,
        netRevenue: netRev,
        totalOrders: Number(row.totalOrders || 0),
        averagePrice: Number(row.averagePrice || 0),
      };
    });

    // 8. Tentukan Title & Subtitle detail filter secara kontekstual (Standar 2026)
    let title = dto.title || 'Laporan Penjualan Produk';
    if (!title.includes('(')) {
      if (hasSelection && formattedData.length > 50) {
        title = `${title} (Koleksi Massal)`;
      } else if (!hasSelection) {
        title = `${title} (Seluruh Data Toko)`;
      }
    }

    let scopeLabel = '';
    if (hasSelection && formattedData.length > 50) {
      scopeLabel = `Cakupan: Data Terpilih Massal (${formattedData.length} Produk)`;
    } else if (hasSelection) {
      scopeLabel = `Cakupan: Sampel Terpilih (${formattedData.length} Produk)`;
    } else {
      scopeLabel = `Cakupan: Seluruh Data Hasil Filter (Total: ${formattedData.length} Produk)`;
    }

    let subtitle = dto.subtitle;
    if (!subtitle) {
      const filterParts: string[] = [scopeLabel, `Periode: ${periodLabel}`];
      if (dto.categoryId) filterParts.push(categoryLabel);
      subtitle = filterParts.join(' • ');
    } else if (!subtitle.includes('Cakupan:')) {
      subtitle = `${scopeLabel} • ${subtitle}`;
    }

    const columns: ReportColumnConfig[] = [
      { key: 'rank', header: 'No', width: 8, align: 'center', format: 'number' },
      { key: 'productName', header: 'Nama Produk', width: 38, align: 'left', format: 'string' },
      { key: 'categoryName', header: 'Kategori', width: 22, align: 'left', format: 'string' },
      { key: 'totalSold', header: 'Unit Terjual', width: 14, align: 'right', format: 'number' },
      { key: 'totalRevenue', header: 'Total Omset Bruto (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'estimatedCommission', header: 'Komisi Platform (Rp)', width: 20, align: 'right', format: 'currency' },
      { key: 'netRevenue', header: 'Penghasilan Bersih (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'totalOrders', header: 'Jumlah Pesanan', width: 16, align: 'right', format: 'number' },
      { key: 'averagePrice', header: 'Harga Rata-Rata (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'currentStock', header: 'Stok Terkini', width: 14, align: 'right', format: 'number' },
      { key: 'status', header: 'Status', width: 14, align: 'center', format: 'string' },
    ];

    return this.reportExporterService.buildReportBuffer({
      title,
      subtitle,
      columns,
      data: formattedData,
      format: dto.format || 'xlsx',
      sheetName: 'Produk Terlaris',
      filenamePrefix: `laporan-penjualan-produk-${shopId}`,
    });
  }

  /**
   * Ekspor data Pesanan Toko (SubOrder) ke format Excel (.xlsx) atau CSV
   * Mendukung selectedIds (hanya pesanan yang dicentang), filter status & tanggal.
   */
  async exportVendorShopOrders(
    shopId: string,
    dto: ExportReportRequestDto,
  ): Promise<GeneratedReportResult> {
    const where: Prisma.SubOrderWhereInput = { shopId };

    if (dto.selectedIds && dto.selectedIds.length > 0) {
      where.id = { in: dto.selectedIds };
    } else {
      if (dto.status?.length) {
        where.status = { in: dto.status as Prisma.EnumSubOrderStatusFilter['in'] };
      }
      if (dto.startDate || dto.endDate) {
        where.createdAt = {
          ...(dto.startDate
            ? { gte: this.normalizeReportDate(dto.startDate, false) }
            : {}),
          ...(dto.endDate
            ? { lte: this.normalizeReportDate(dto.endDate, true) }
            : {}),
        };
      }
      if (dto.search?.trim()) {
        const search = dto.search.trim();
        where.OR = [
          { id: { contains: search, mode: 'insensitive' } },
          { parentOrderId: { contains: search, mode: 'insensitive' } },
          { trackingNumber: { contains: search, mode: 'insensitive' } },
          {
            parentOrder: {
              is: { customerName: { contains: search, mode: 'insensitive' } },
            },
          },
        ];
      }
    }

    const sortFields = ['id', 'createdAt', 'totalAmount', 'status'] as const;
    const sortBy = sortFields.includes(
      dto.sortBy as (typeof sortFields)[number],
    )
      ? dto.sortBy!
      : 'createdAt';
    const sortOrder = dto.sortOrder === 'asc' ? 'asc' : 'desc';

    const subOrders = await this.prisma.subOrder.findMany({
      where,
      take: 5000,
      include: { parentOrder: true, items: true },
      orderBy: { [sortBy]: sortOrder },
    });

    const hasSelection = Array.isArray(dto.selectedIds) && dto.selectedIds.length > 0;
    let periodLabel = 'Semua Periode';
    if (dto.startDate || dto.endDate) {
      periodLabel = `${dto.startDate || 'Awal'} s/d ${dto.endDate || 'Sekarang'}`;
    }

    // Tentukan Title & Subtitle transaksi secara kontekstual (Standar 2026)
    let title = dto.title || 'Laporan Transaksi Penjualan';
    if (!title.includes('(')) {
      if (hasSelection && subOrders.length > 50) {
        title = `${title} (Koleksi Massal)`;
      } else if (!hasSelection) {
        title = `${title} (Seluruh Data Toko)`;
      }
    }

    let scopeLabel = '';
    if (hasSelection && subOrders.length > 50) {
      scopeLabel = `Cakupan: Data Terpilih Massal (${subOrders.length} Pesanan)`;
    } else if (hasSelection) {
      scopeLabel = `Cakupan: Sampel Terpilih (${subOrders.length} Pesanan)`;
    } else {
      scopeLabel = `Cakupan: Seluruh Data Hasil Filter (Total: ${subOrders.length} Pesanan)`;
    }

    let subtitle = dto.subtitle;
    if (!subtitle) {
      const filterParts: string[] = [scopeLabel, `Periode: ${periodLabel}`];
      if (dto.status?.length) {
        filterParts.push(`Status: ${dto.status.join(', ')}`);
      }
      subtitle = filterParts.join(' • ');
    } else if (!subtitle.includes('Cakupan:')) {
      subtitle = `${scopeLabel} • ${subtitle}`;
    }

    const formattedData = subOrders.map((so, index) => {
      const subtotal = Number(so.subtotal || 0);
      const shippingCost = Number(so.shippingCost || 0);
      const totalAmount = Number(so.totalAmount || subtotal + shippingCost);
      const adminFeeAmount = Number(so.adminFeeAmount || 0);
      const isCancelledOrReturned = ['CANCELLED', 'RETURNED'].includes(so.status);
      const netPayoutAmount = isCancelledOrReturned
        ? 0
        : Number((subtotal + shippingCost - adminFeeAmount).toFixed(2));
      const settlementStatus =
        so.status === 'COMPLETED'
          ? 'Sudah Cair ke Dompet'
          : isCancelledOrReturned
            ? 'Dibatalkan / Tidak Cair'
            : so.status === 'PENDING'
              ? 'Menunggu Pembayaran'
              : 'Tertahan di Escrow';

      return {
        no: index + 1,
        id: so.id,
        parentOrderId: so.parentOrderId,
        createdAt: so.createdAt ? new Date(so.createdAt).toLocaleString('id-ID') : '-',
        customerName: so.parentOrder?.customerName || '-',
        status: so.status,
        settlementStatus,
        subtotal,
        shippingCost,
        totalAmount,
        adminFeeAmount: isCancelledOrReturned ? 0 : adminFeeAmount,
        netPayoutAmount,
        courierName: so.courierName || '-',
        trackingNumber: so.trackingNumber || '-',
      };
    });

    const columns: ReportColumnConfig[] = [
      { key: 'no', header: 'No', width: 8, align: 'center', format: 'number' },
      { key: 'id', header: 'ID Sub Order', width: 28, align: 'left', format: 'string' },
      { key: 'parentOrderId', header: 'ID Pesanan Induk', width: 28, align: 'left', format: 'string' },
      { key: 'createdAt', header: 'Waktu Transaksi', width: 22, align: 'center', format: 'string' },
      { key: 'customerName', header: 'Pelanggan', width: 24, align: 'left', format: 'string' },
      { key: 'status', header: 'Status Pesanan', width: 16, align: 'center', format: 'string' },
      { key: 'settlementStatus', header: 'Status Dana', width: 24, align: 'center', format: 'string' },
      { key: 'subtotal', header: 'Subtotal Produk (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'shippingCost', header: 'Ongkos Kirim (Rp)', width: 18, align: 'right', format: 'currency' },
      { key: 'totalAmount', header: 'Total Pembayaran Gross (Rp)', width: 26, align: 'right', format: 'currency' },
      { key: 'adminFeeAmount', header: 'Potongan Biaya Admin (Rp)', width: 24, align: 'right', format: 'currency' },
      { key: 'netPayoutAmount', header: 'Penghasilan Bersih Net (Rp)', width: 26, align: 'right', format: 'currency' },
      { key: 'courierName', header: 'Kurir', width: 16, align: 'left', format: 'string' },
      { key: 'trackingNumber', header: 'No. Resi', width: 22, align: 'left', format: 'string' },
    ];

    return this.reportExporterService.buildReportBuffer({
      title,
      subtitle,
      columns,
      data: formattedData,
      format: dto.format || 'xlsx',
      sheetName: 'Daftar Pesanan',
      filenamePrefix: `laporan-transaksi-pesanan-${shopId}`,
    });
  }

  /**
   * Ambil pesanan toko (SubOrder) untuk Vendor
   */
  async getShopOrders(
    shopId: string,
    query: {
      page?: number;
      limit?: number;
      status?: string[];
      startDate?: string;
      endDate?: string;
      search?: string;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    },
  ) {
    // Reconcile SLA sengketa kadaluarsa secara proaktif (Lazy Heartbeat)
    this.evaluateExpiredDisputes().catch(() => {});

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;
    const where: Prisma.SubOrderWhereInput = { shopId };
    if (query.status?.length) {
      where.status = { in: query.status as Prisma.EnumSubOrderStatusFilter['in'] };
    }
    if (query.startDate || query.endDate) {
      where.createdAt = {
        ...(query.startDate
          ? { gte: this.normalizeReportDate(query.startDate, false) }
          : {}),
        ...(query.endDate
          ? { lte: this.normalizeReportDate(query.endDate, true) }
          : {}),
      };
    }
    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { id: { contains: search, mode: 'insensitive' } },
        { parentOrderId: { contains: search, mode: 'insensitive' } },
        { trackingNumber: { contains: search, mode: 'insensitive' } },
        {
          parentOrder: {
            is: { customerName: { contains: search, mode: 'insensitive' } },
          },
        },
        {
          parentOrder: {
            is: { customerEmail: { contains: search, mode: 'insensitive' } },
          },
        },
        {
          items: {
            some: { productName: { contains: search, mode: 'insensitive' } },
          },
        },
      ];
    }

    const escrowStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
    ] as const;
    const cancelledStatuses = ['CANCELLED', 'RETURNED'] as const;

    const includeCompleted =
      !query.status?.length || query.status.includes('COMPLETED');
    const requestedEscrowStatuses = query.status?.length
      ? escrowStatuses.filter((status) => query.status?.includes(status))
      : [...escrowStatuses];
    const requestedCancelledStatuses = query.status?.length
      ? cancelledStatuses.filter((status) => query.status?.includes(status))
      : [...cancelledStatuses];

    const sortFields = ['id', 'createdAt', 'totalAmount', 'status'] as const;
    const sortBy = sortFields.includes(
      query.sortBy as (typeof sortFields)[number],
    )
      ? query.sortBy!
      : 'createdAt';
    const sortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const completedWhere: Prisma.SubOrderWhereInput = {
      ...where,
      status: includeCompleted ? 'COMPLETED' : { in: [] },
    };
    const escrowWhere: Prisma.SubOrderWhereInput = {
      ...where,
      status: { in: requestedEscrowStatuses },
    };
    const cancelledWhere: Prisma.SubOrderWhereInput = {
      ...where,
      status: { in: requestedCancelledStatuses },
    };

    const [
      subOrders,
      total,
      completedAggregate,
      escrowAggregate,
      cancelledAggregate,
    ] = await Promise.all([
      this.prisma.subOrder.findMany({
        where,
        skip,
        take: limit,
        include: { items: true, parentOrder: true, dispute: true },
        orderBy: { [sortBy]: sortOrder },
      }),
      this.prisma.subOrder.count({ where }),
      this.prisma.subOrder.aggregate({
        where: completedWhere,
        _sum: {
          subtotal: true,
          shippingCost: true,
          totalAmount: true,
          adminFeeAmount: true,
        },
        _count: { id: true },
      }),
      this.prisma.subOrder.aggregate({
        where: escrowWhere,
        _sum: {
          subtotal: true,
          shippingCost: true,
          totalAmount: true,
          adminFeeAmount: true,
        },
        _count: { id: true },
      }),
      this.prisma.subOrder.aggregate({
        where: cancelledWhere,
        _sum: { totalAmount: true },
        _count: { id: true },
      }),
    ]);

    const missingProductIds: string[] = [];
    for (const so of subOrders) {
      for (const item of so.items) {
        if (!(item as any).productImage && item.productId) {
          missingProductIds.push(item.productId);
        }
      }
    }

    const productMap =
      missingProductIds.length > 0
        ? await this.productContract.getProductsBatch(missingProductIds)
        : new Map();

    const voucherIds = subOrders
      .map((so: any) => so.parentOrder?.voucherId || so.voucherId)
      .filter(Boolean);
    const voucherMap = await this.getVouchersMap(voucherIds);

    const completedOrdersCount = completedAggregate._count.id ?? 0;
    const completedSubtotal = Number(completedAggregate._sum.subtotal ?? 0);
    const completedShipping = Number(completedAggregate._sum.shippingCost ?? 0);
    const completedGross = Number(
      completedAggregate._sum.totalAmount ??
        completedSubtotal + completedShipping,
    );
    const completedAdminFee = Number(
      completedAggregate._sum.adminFeeAmount ?? 0,
    );
    const completedNetRevenue = Number(
      (completedSubtotal + completedShipping - completedAdminFee).toFixed(2),
    );

    const escrowOrdersCount = escrowAggregate._count.id ?? 0;
    const escrowSubtotal = Number(escrowAggregate._sum.subtotal ?? 0);
    const escrowShipping = Number(escrowAggregate._sum.shippingCost ?? 0);
    const escrowGross = Number(
      escrowAggregate._sum.totalAmount ?? escrowSubtotal + escrowShipping,
    );
    const escrowAdminFee = Number(escrowAggregate._sum.adminFeeAmount ?? 0);
    const escrowNetRevenue = Number(
      (escrowSubtotal + escrowShipping - escrowAdminFee).toFixed(2),
    );

    const cancelledOrdersCount = cancelledAggregate._count.id ?? 0;
    const cancelledGrossAmount = Number(
      cancelledAggregate._sum.totalAmount ?? 0,
    );

    const isOnlyEscrowFiltered =
      !includeCompleted && requestedEscrowStatuses.length > 0;
    const primaryNetRevenue = isOnlyEscrowFiltered
      ? escrowNetRevenue
      : completedNetRevenue;
    const primaryOrdersCount = isOnlyEscrowFiltered
      ? escrowOrdersCount
      : completedOrdersCount;

    return {
      data: subOrders.map((so: any) =>
        this.formatSubOrderResponse(so, productMap, voucherMap),
      ),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
        hasPrev: page > 1,
      },
      summary: {
        totalRevenue: primaryNetRevenue,
        netRevenue: completedNetRevenue,
        grossRevenue: completedGross,
        subtotalAmount: completedSubtotal,
        shippingAmount: completedShipping,
        totalAdminFee: completedAdminFee,
        completedOrdersCount,
        escrowRevenue: escrowNetRevenue,
        escrowGrossRevenue: escrowGross,
        escrowAdminFee,
        escrowOrdersCount,
        cancelledOrdersCount,
        cancelledGrossAmount,
        totalOrders: primaryOrdersCount,
        allActiveOrdersCount: completedOrdersCount + escrowOrdersCount,
        avgOrderValue:
          primaryOrdersCount > 0
            ? Number((primaryNetRevenue / primaryOrdersCount).toFixed(2))
            : 0,
        avgGrossOrderValue:
          completedOrdersCount > 0
            ? Number((completedGross / completedOrdersCount).toFixed(2))
            : 0,
      },
    };
  }

  /**
   * Ambil detail satu SubOrder berdasarkan ID
   */
  async getSubOrderById(subOrderId: string, user?: any) {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { items: true, parentOrder: true, dispute: true },
    });

    if (!subOrder) {
      throw new NotFoundException(
        `SubOrder dengan ID ${subOrderId} tidak ditemukan`,
      );
    }

    if (user) {
      let isGlobalAdmin =
        user.global_permissions?.includes('order:read_all') ||
        user.global_permissions?.includes('order:manage_all') ||
        ['SUPER_ADMIN', 'ADMIN'].includes(user.primaryRole);
      let isShopOwner =
        user.tenant_permissions?.[subOrder.shopId]?.includes('order:read');
      const isBuyer =
        subOrder.userId === user.userId ||
        subOrder.parentOrder?.userId === user.userId;

      // Fallback for JWT missing permissions
      if (!isGlobalAdmin && !isShopOwner && !isBuyer && user.userId) {
        const checkRead = await this.userContract.validateUserPermissions(
          user.userId,
          ['order:read'],
          subOrder.shopId,
        );
        isShopOwner = checkRead.is_authorized;
      }

      if (!isGlobalAdmin && !isShopOwner && !isBuyer) {
        throw new ForbiddenException(
          'Akses ditolak: Anda tidak memiliki izin untuk melihat pesanan ini',
        );
      }
    }

    const voucherIds = [subOrder.parentOrder?.voucherId, (subOrder as any).voucherId].filter(Boolean);
    const voucherMap = await this.getVouchersMap(voucherIds);

    const formatted = this.formatSubOrderResponse(subOrder, undefined, voucherMap);

    if (formatted.refundInfo && this.paymentContract && subOrder.parentOrderId) {
      try {
        const payMap = await this.paymentContract.getPaymentsRefundSummaryByOrderIds([
          subOrder.parentOrderId,
        ]);
        const paySummary = payMap.get(subOrder.parentOrderId);
        if (paySummary) {
          if (paySummary.paymentMethod) formatted.refundInfo.paymentMethod = paySummary.paymentMethod;
          if (paySummary.bankCode) formatted.refundInfo.bankCode = paySummary.bankCode;
          if (paySummary.destinationLabel) formatted.refundInfo.destinationLabel = paySummary.destinationLabel;
          if (paySummary.estimatedSla) formatted.refundInfo.estimatedSla = paySummary.estimatedSla;
          if (paySummary.refund) {
            formatted.refundInfo.transactionId =
              paySummary.refund.transactionId || paySummary.refund.id || formatted.refundInfo.transactionId;
            if (paySummary.refund.amount) formatted.refundInfo.refundAmount = paySummary.refund.amount;
            if (paySummary.refund.status) formatted.refundInfo.refundStatus = paySummary.refund.status;
            if (paySummary.refund.processedAt) formatted.refundInfo.processedAt = paySummary.refund.processedAt;
          }
        }
      } catch (err) {
        this.logger.warn(`Failed to enrich single subOrder refundInfo: ${err}`);
      }
    }

    return formatted;
  }

  /**
   * Update status pesanan oleh vendor (SubOrder), misal input resi
   */
  async updateSubOrderStatus(
    subOrderId: string,
    status: string,
    trackingNumber?: string,
    user?: any,
  ) {
    if (['DELIVERED', 'COMPLETED'].includes(status)) {
      throw new BadRequestException(
        'Vendor tidak diizinkan mengubah status ke DELIVERED atau COMPLETED',
      );
    }

    if (!['PROCESSING', 'PACKED', 'SHIPPED'].includes(status)) {
      throw new BadRequestException(
        'Vendor hanya dapat mengubah status ke PROCESSING, PACKED, atau SHIPPED melalui endpoint ini',
      );
    }
    const requiredPermission =
      status === 'SHIPPED' ? 'order:ship' : 'order:process';

    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
    });
    if (!subOrder) throw new NotFoundException('Pesanan tidak ditemukan');

    if (user) {
      let isGlobalAdmin =
        user.global_permissions?.includes(requiredPermission) ||
        ['SUPER_ADMIN', 'ADMIN'].includes(user.primaryRole);
      let isShopOwner =
        user.tenant_permissions?.[subOrder.shopId]?.includes(requiredPermission);

      // Fallback for JWT missing permissions
      if (!isGlobalAdmin && !isShopOwner && user.userId) {
        const checkPermission = await this.userContract.validateUserPermissions(
          user.userId,
          [requiredPermission],
          subOrder.shopId,
        );
        isShopOwner = checkPermission.is_authorized;
      }

      if (!isGlobalAdmin && !isShopOwner) {
        throw new ForbiddenException(
          'Akses ditolak: Anda tidak memiliki izin untuk mengubah status pesanan toko ini',
        );
      }
    }

    // Validasi input resi saat status SHIPPED
    if (
      status === 'SHIPPED' &&
      !trackingNumber &&
      !subOrder.trackingNumber
    ) {
      throw new BadRequestException(
        'Nomor resi pengiriman wajib diisi saat status SHIPPED',
      );
    }

    const data: any = { status };
    if (trackingNumber) {
      data.trackingNumber = trackingNumber;
    }

    const updated = await this.prisma.subOrder.update({
      where: { id: subOrderId },
      data,
      include: { items: true, parentOrder: true, dispute: true },
    });

    // Publikasikan event suborder.shipped ke Kafka untuk notifikasi pengiriman ke buyer
    if (status === 'SHIPPED') {
      let shopDetails: any = null;
      try {
        shopDetails = await this.vendorContract.getShopDetails(updated.shopId);
      } catch (e) {
        // Fallback gracefully
      }

      this.eventEmitter.emit('suborder.shipped', {
        subOrderId: updated.id,
        parentOrderId: updated.parentOrderId,
        shopId: updated.shopId,
        shopName: shopDetails?.name || 'Toko Larisin',
        userId: updated.userId,
        customerName: updated.parentOrder?.customerName,
        customerEmail: updated.parentOrder?.customerEmail,
        trackingNumber: updated.trackingNumber || trackingNumber || '',
        courierName: updated.courierName || 'Kurir Reguler',
        estimatedDelivery: updated.shippingEstimate || '1-3 hari kerja',
        shippingAddressStreet: updated.parentOrder?.shippingAddressStreet,
        shippingAddressCity: updated.parentOrder?.shippingAddressCity,
        timestamp: new Date().toISOString(),
      });
    }

    return this.formatSubOrderResponse(updated);
  }

  /**
   * Pembatalan pesanan oleh customer (Standar E-Commerce 2026 Shopee & Tokopedia Parity)
   */
  async cancelSubOrder(userId: string, subOrderId: string, dto?: any) {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { items: true, parentOrder: true, dispute: true },
    });

    if (!subOrder) throw new NotFoundException('Pesanan tidak ditemukan');
    if (subOrder.userId !== userId)
      throw new BadRequestException('Akses ditolak');

    // 1. Golden Rule 2026: Larangan mutlak pembatalan saat barang sudah dalam pengiriman
    if (subOrder.status === 'SHIPPED') {
      throw new BadRequestException(
        'Pesanan yang sudah dalam proses pengiriman tidak dapat dibatalkan. Silakan tunggu barang sampai dan ajukan komplain/retur.',
      );
    }

    if (['DELIVERED', 'COMPLETED', 'RETURNED'].includes(subOrder.status)) {
      throw new BadRequestException(
        'Pesanan telah tiba di tujuan atau selesai. Gunakan menu komplain/retur jika ada kendala produk.',
      );
    }

    if (subOrder.status === 'CANCELLED') {
      throw new BadRequestException('Pesanan sudah dibatalkan sebelumnya.');
    }

    // Normalisasi parameter alasan & keterangan (100% Opsional bagi pembeli)
    const reasonCode = (typeof dto === 'object' && dto?.reasonCode) ? String(dto.reasonCode).trim() : 'BUYER_UNSPECIFIED';
    const reason = (typeof dto === 'object' && dto?.reason) ? String(dto.reason).trim() : (typeof dto === 'string' && dto.trim() ? dto.trim() : 'Dibatalkan oleh pembeli');
    const note = (typeof dto === 'object' && dto?.note) ? String(dto.note).trim() : null;

    // Kalkulasi presisi buyerPaidAmount (uang riil pembeli untuk sub-order ini setelah diskon voucher proporsional)
    const subtotalDec = new Decimal(subOrder.subtotal?.toString() || '0');
    const shippingDec = new Decimal(subOrder.shippingCost?.toString() || '0');
    let allocatedDiscount = 0;
    if ((subOrder as any).discountAmount !== undefined && (subOrder as any).discountAmount !== null) {
      allocatedDiscount = Number((subOrder as any).discountAmount);
    } else if (subOrder.parentOrder?.discountAmount) {
      const parentDiscount = Number(subOrder.parentOrder.discountAmount);
      const parentSubtotal = Number(subOrder.parentOrder.subtotal || 0);
      if (parentSubtotal > 0) {
        allocatedDiscount = Math.round((subtotalDec.toNumber() / parentSubtotal) * parentDiscount);
      } else {
        allocatedDiscount = parentDiscount;
      }
    }
    const effectiveBuyerPaidAmount = Math.max(0, subtotalDec.plus(shippingDec).minus(allocatedDiscount).toNumber());

    // 2. Jika status PACKED: Pembatalan non-instan (SLA 24 Jam ke seller)
    if (subOrder.status === 'PACKED') {
      if (subOrder.cancelRequestedAt) {
        return {
          ...this.formatSubOrderResponse(subOrder),
          cancelRequested: true,
          message: 'Permintaan pembatalan telah diajukan sebelumnya. Menunggu respons penjual maks. 24 jam.',
        };
      }

      const updated = await this.prisma.subOrder.update({
        where: { id: subOrderId },
        data: {
          cancelRequestedAt: new Date(),
          cancelReasonCode: reasonCode,
          cancelReason: reason,
          cancelNote: note,
        },
        include: { items: true, parentOrder: true, dispute: true },
      });

      this.eventEmitter.emit('suborder.cancel_requested', {
        subOrderId: subOrder.id,
        parentOrderId: subOrder.parentOrderId,
        shopId: subOrder.shopId,
        userId: subOrder.userId,
        customerName: subOrder.parentOrder?.customerName,
        customerEmail: subOrder.parentOrder?.customerEmail,
        reason,
        reasonCode,
        note,
        totalAmount: subOrder.totalAmount?.toString(),
        buyerPaidAmount: effectiveBuyerPaidAmount,
        timestamp: new Date().toISOString(),
      });

      return {
        ...this.formatSubOrderResponse(updated),
        cancelRequested: true,
        message:
          'Permintaan pembatalan telah dikirimkan ke penjual. Penjual memiliki waktu 24 jam untuk merespons.',
      };
    }

    // 3. Jika status PENDING atau PAID / PROCESSING: Batal instan
    const isPaid =
      subOrder.status === 'PAID' ||
      subOrder.status === 'PROCESSING' ||
      subOrder.paymentStatus === 'PAID';

    const updated = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.subOrder.update({
        where: { id: subOrderId },
        data: {
          status: 'CANCELLED',
          paymentStatus: isPaid ? 'REFUNDED' : subOrder.paymentStatus,
          cancelReasonCode: reasonCode,
          cancelReason: reason,
          cancelNote: note,
          cancelledBy: 'BUYER',
          cancelledAt: new Date(),
        },
        include: { items: true, parentOrder: true, dispute: true },
      });

      // Cascade ParentOrder: Jika seluruh sub-order dalam invoice ini sudah CANCELLED/RETURNED
      const remainingActiveSubOrders = await tx.subOrder.findMany({
        where: {
          parentOrderId: subOrder.parentOrderId,
          id: { not: subOrderId },
          status: { notIn: ['CANCELLED', 'RETURNED'] },
        },
      });

      if (remainingActiveSubOrders.length === 0) {
        await tx.parentOrder.update({
          where: { id: subOrder.parentOrderId },
          data: {
            status: 'CANCELLED',
            paymentStatus: isPaid ? 'REFUNDED' : subOrder.parentOrder?.paymentStatus,
          },
        });

        // Pulihkan UserVoucher agar kupon pembeli tidak hangus jika pesanan batal
        if (subOrder.parentOrder?.voucherId && subOrder.parentOrder?.userId) {
          await tx.userVoucher.updateMany({
            where: {
              voucherId: subOrder.parentOrder.voucherId,
              userId: subOrder.parentOrder.userId,
              isUsed: true,
            },
            data: { isUsed: false },
          });
        }
      }

      return sub;
    });

    // Publikasikan event suborder.cancelled ke Kafka / EventEmitter2
    this.eventEmitter.emit('suborder.cancelled', {
      subOrderId: updated.id,
      parentOrderId: updated.parentOrderId,
      shopId: updated.shopId,
      userId: updated.userId,
      customerName: updated.parentOrder?.customerName,
      customerEmail: updated.parentOrder?.customerEmail,
      reason,
      reasonCode,
      note,
      totalAmount: updated.totalAmount?.toString(),
      buyerPaidAmount: effectiveBuyerPaidAmount,
      items: updated.items.map((it) => ({
        productId: it.productId,
        quantity: it.quantity,
      })),
      timestamp: new Date().toISOString(),
    });

    // Jika pesanan sudah lunas, picu pengembalian dana tertutup via Midtrans sebesar buyerPaidAmount riil
    if (isPaid && effectiveBuyerPaidAmount > 0) {
      this.eventEmitter.emit('suborder.cancelled_refund_required', {
        subOrderId: updated.id,
        parentOrderId: updated.parentOrderId,
        shopId: updated.shopId,
        userId: updated.userId,
        amount: effectiveBuyerPaidAmount,
        reason: reason || 'Dibatalkan oleh pembeli sebelum pengiriman',
        reasonCode,
        note,
        timestamp: new Date().toISOString(),
      });
    }

    return this.formatSubOrderResponse(updated);
  }

  /**
   * Pembatalan pesanan oleh vendor (saat PAID / PROCESSING / PACKED)
   */
  async vendorCancelSubOrder(subOrderId: string, reasonOrDto?: any, user?: any) {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { items: true, parentOrder: true, dispute: true },
    });

    if (!subOrder) throw new NotFoundException('Pesanan tidak ditemukan');

    if (user) {
      let isGlobalAdmin =
        user.global_permissions?.includes('order:cancel') ||
        ['SUPER_ADMIN', 'ADMIN'].includes(user.primaryRole);
      let isShopOwner =
        user.tenant_permissions?.[subOrder.shopId]?.includes('order:cancel');

      // Fallback for JWT missing permissions
      if (!isGlobalAdmin && !isShopOwner && user.userId) {
        const check = await this.userContract.validateUserPermissions(
          user.userId,
          ['order:cancel'],
          subOrder.shopId,
        );
        isShopOwner = check.is_authorized;
      }

      if (!isGlobalAdmin && !isShopOwner) {
        throw new ForbiddenException(
          'Akses ditolak: Anda tidak memiliki izin untuk membatalkan pesanan toko ini',
        );
      }
    }

    if (!['PAID', 'PROCESSING', 'PACKED'].includes(subOrder.status)) {
      throw new BadRequestException(
        'Vendor hanya dapat membatalkan pesanan berstatus PAID, PROCESSING, atau PACKED',
      );
    }

    const reasonCode = (typeof reasonOrDto === 'object' && reasonOrDto?.reasonCode) ? String(reasonOrDto.reasonCode).trim() : 'SELLER_CANCELLED';
    const reason = (typeof reasonOrDto === 'object' && reasonOrDto?.reason) ? String(reasonOrDto.reason).trim() : (typeof reasonOrDto === 'string' && reasonOrDto.trim() ? reasonOrDto.trim() : 'Dibatalkan oleh penjual');
    const note = (typeof reasonOrDto === 'object' && reasonOrDto?.note) ? String(reasonOrDto.note).trim() : null;

    // Kalkulasi buyerPaidAmount riil untuk refund
    const subtotalDec = new Decimal(subOrder.subtotal?.toString() || '0');
    const shippingDec = new Decimal(subOrder.shippingCost?.toString() || '0');
    let allocatedDiscount = 0;
    if ((subOrder as any).discountAmount !== undefined && (subOrder as any).discountAmount !== null) {
      allocatedDiscount = Number((subOrder as any).discountAmount);
    } else if (subOrder.parentOrder?.discountAmount) {
      const parentDiscount = Number(subOrder.parentOrder.discountAmount);
      const parentSubtotal = Number(subOrder.parentOrder.subtotal || 0);
      if (parentSubtotal > 0) {
        allocatedDiscount = Math.round((subtotalDec.toNumber() / parentSubtotal) * parentDiscount);
      } else {
        allocatedDiscount = parentDiscount;
      }
    }
    const effectiveBuyerPaidAmount = Math.max(0, subtotalDec.plus(shippingDec).minus(allocatedDiscount).toNumber());

    const isPaid = subOrder.status === 'PAID' || subOrder.paymentStatus === 'PAID';

    const updated = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.subOrder.update({
        where: { id: subOrderId },
        data: {
          status: 'CANCELLED',
          paymentStatus: isPaid ? 'REFUNDED' : subOrder.paymentStatus,
          cancelReasonCode: reasonCode,
          cancelReason: reason,
          cancelNote: note,
          cancelledBy: 'SELLER',
          cancelledAt: new Date(),
        },
        include: { items: true, parentOrder: true, dispute: true },
      });

      // Cascade ParentOrder jika seluruh sub-order CANCELLED
      const remainingActive = await tx.subOrder.findMany({
        where: {
          parentOrderId: subOrder.parentOrderId,
          id: { not: subOrderId },
          status: { notIn: ['CANCELLED', 'RETURNED'] },
        },
      });

      if (remainingActive.length === 0) {
        await tx.parentOrder.update({
          where: { id: subOrder.parentOrderId },
          data: {
            status: 'CANCELLED',
            paymentStatus: isPaid ? 'REFUNDED' : subOrder.parentOrder?.paymentStatus,
          },
        });
      }

      return sub;
    });

    // Publikasikan event suborder.cancelled
    this.eventEmitter.emit('suborder.cancelled', {
      subOrderId: updated.id,
      parentOrderId: updated.parentOrderId,
      shopId: updated.shopId,
      userId: updated.userId,
      customerName: updated.parentOrder?.customerName,
      customerEmail: updated.parentOrder?.customerEmail,
      reason,
      reasonCode,
      note,
      totalAmount: updated.totalAmount?.toString(),
      buyerPaidAmount: effectiveBuyerPaidAmount,
      items: updated.items.map((it) => ({
        productId: it.productId,
        quantity: it.quantity,
      })),
      timestamp: new Date().toISOString(),
    });

    // Picu pengembalian dana tertutup via Midtrans untuk pesanan lunas
    if (isPaid && effectiveBuyerPaidAmount > 0) {
      this.eventEmitter.emit('suborder.cancelled_refund_required', {
        subOrderId: updated.id,
        parentOrderId: updated.parentOrderId,
        shopId: updated.shopId,
        userId: updated.userId,
        amount: effectiveBuyerPaidAmount,
        reason: reason || 'Dibatalkan oleh penjual',
        reasonCode,
        note,
        timestamp: new Date().toISOString(),
      });
    }

    return this.formatSubOrderResponse(updated);
  }

  /**
   * Summary jumlah order per status untuk badge vendor
   */
  async getOrderSummary(shopId: string) {
    const counts = await this.prisma.subOrder.groupBy({
      by: ['status'],
      where: { shopId },
      _count: { id: true },
    });

    const byStatus: Record<string, number> = {
      PENDING: 0,
      PAID: 0,
      PROCESSING: 0,
      PACKED: 0,
      SHIPPED: 0,
      DELIVERED: 0,
      COMPLETED: 0,
      CANCELLED: 0,
      RETURNED: 0,
    };

    let needsAction = 0;
    counts.forEach((c: any) => {
      byStatus[c.status] = c._count.id;
      if (c.status === 'PAID') needsAction += c._count.id;
    });

    return {
      needsAction,
      byStatus,
    };
  }

  /**
   * Ringkasan jumlah pesanan per status untuk Buyer Badge di Storefront (Standar 2026)
   */
  async getUserOrderSummary(userId: string) {
    const counts = await this.prisma.subOrder.groupBy({
      by: ['status'],
      where: { userId },
      _count: { id: true },
    });

    const byStatus: Record<string, number> = {
      PENDING: 0,
      PAID: 0,
      PROCESSING: 0,
      PACKED: 0,
      SHIPPED: 0,
      DELIVERED: 0,
      COMPLETED: 0,
      CANCELLED: 0,
      RETURNED: 0,
    };

    let total = 0;
    let activeCount = 0;

    counts.forEach((c: any) => {
      const count = c._count.id;
      byStatus[c.status] = count;
      total += count;
      if (
        [
          'PENDING',
          'PAID',
          'PROCESSING',
          'PACKED',
          'SHIPPED',
          'DELIVERED',
        ].includes(c.status)
      ) {
        activeCount += count;
      }
    });

    return {
      total,
      activeCount,
      byStatus,
    };
  }

  /**
   * Mengambil data laporan buku besar (ledger) untuk B2B Admin & Vendor.
   */
  async getLedgerReports(query: {
    startDate?: string;
    endDate?: string;
    vendorId?: string;
    type?: string;
    page?: number;
    limit?: number;
    search?: string;
    status?: string[];
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
  }) {
    const {
      startDate,
      endDate,
      vendorId,
      page = 1,
      limit = 10,
      search,
      status,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;
    const skip = (page - 1) * limit;

    const whereClause: Prisma.SubOrderWhereInput = {
      paymentStatus: 'PAID',
    };

    const targetShopId = (query as any).shopId || vendorId;
    if (targetShopId && targetShopId !== 'ALL') {
      whereClause.shopId = targetShopId;
    }

    if (status?.length) {
      whereClause.status = { in: status as Prisma.EnumSubOrderStatusFilter['in'] };
    } else {
      whereClause.status = { notIn: ['CANCELLED', 'RETURNED'] };
    }
    if (search) {
      whereClause.OR = [
        { id: { contains: search, mode: 'insensitive' } },
        { parentOrderId: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (startDate || endDate) {
      whereClause.createdAt = {
        ...(startDate
          ? { gte: this.normalizeReportDate(startDate, false) }
          : {}),
        ...(endDate
          ? { lte: this.normalizeReportDate(endDate, true) }
          : {}),
      };
    }

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`"paymentStatus" = 'PAID'`,
    ];
    if (vendorId) {
      sqlConditions.push(Prisma.sql`"shopId" = ${vendorId}`);
    }
    if (status?.length) {
      sqlConditions.push(
        Prisma.sql`"status" IN (${Prisma.join(status)})`,
      );
    } else {
      sqlConditions.push(
        Prisma.sql`"status" NOT IN ('CANCELLED', 'RETURNED')`,
      );
    }
    if (search) {
      const pattern = `%${search}%`;
      sqlConditions.push(
        Prisma.sql`("id" ILIKE ${pattern} OR "parentOrderId" ILIKE ${pattern})`,
      );
    }
    if (startDate) {
      sqlConditions.push(
        Prisma.sql`"createdAt" >= ${this.normalizeReportDate(startDate, false)}`,
      );
    }
    if (endDate) {
      sqlConditions.push(
        Prisma.sql`"createdAt" <= ${this.normalizeReportDate(endDate, true)}`,
      );
    }
    const sortExpression: Record<string, string> = {
      createdAt: '"createdAt"',
      date: '"createdAt"',
      totalAmount: '"totalAmount"',
      grossAmount: '"subtotal" + "shippingCost"',
      commission: '"adminFeeAmount"',
      netPayout: '"subtotal" + "shippingCost" - "adminFeeAmount"',
      status: '"status"',
    };
    const orderExpression = Prisma.raw(sortExpression[sortBy] ?? '"createdAt"');
    const direction = Prisma.raw(sortOrder === 'asc' ? 'ASC' : 'DESC');
    const whereSql = Prisma.join(sqlConditions, ' AND ');

    const [orderedIds, total, aggregate, dailySales, statusAggregates] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "sub_orders"
        WHERE ${whereSql}
        ORDER BY ${orderExpression} ${direction}, "createdAt" DESC
        LIMIT ${limit} OFFSET ${skip}
      `),
      this.prisma.subOrder.count({ where: whereClause }),
      this.prisma.subOrder.aggregate({
        where: whereClause,
        _sum: {
          subtotal: true,
          shippingCost: true,
          adminFeeAmount: true,
        },
      }),
      this.prisma.$queryRaw<Array<{ date: Date; revenue: Prisma.Decimal }>>(
        Prisma.sql`
          SELECT DATE("createdAt") AS "date",
                 SUM("subtotal" + "shippingCost") AS "revenue"
          FROM "sub_orders"
          WHERE ${whereSql}
          GROUP BY DATE("createdAt")
          ORDER BY DATE("createdAt") ASC
        `,
      ),
      this.prisma.$queryRaw<
        Array<{
          completedGross: Prisma.Decimal;
          completedCommission: Prisma.Decimal;
          completedPayout: Prisma.Decimal;
          escrowGross: Prisma.Decimal;
          escrowCommission: Prisma.Decimal;
          escrowPayout: Prisma.Decimal;
        }>
      >(Prisma.sql`
        SELECT
          COALESCE(SUM(CASE WHEN "status" = 'COMPLETED' THEN ("subtotal" + "shippingCost") ELSE 0 END), 0)::numeric AS "completedGross",
          COALESCE(SUM(CASE WHEN "status" = 'COMPLETED' THEN "adminFeeAmount" ELSE 0 END), 0)::numeric AS "completedCommission",
          COALESCE(SUM(CASE WHEN "status" = 'COMPLETED' THEN ("subtotal" + "shippingCost" - "adminFeeAmount") ELSE 0 END), 0)::numeric AS "completedPayout",
          COALESCE(SUM(CASE WHEN "status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN ("subtotal" + "shippingCost") ELSE 0 END), 0)::numeric AS "escrowGross",
          COALESCE(SUM(CASE WHEN "status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN "adminFeeAmount" ELSE 0 END), 0)::numeric AS "escrowCommission",
          COALESCE(SUM(CASE WHEN "status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN ("subtotal" + "shippingCost" - "adminFeeAmount") ELSE 0 END), 0)::numeric AS "escrowPayout"
        FROM "sub_orders"
        WHERE ${whereSql}
      `),
    ]);

    const subOrders = orderedIds.length
      ? await this.prisma.subOrder.findMany({
          where: { id: { in: orderedIds.map(({ id }) => id) } },
          include: { parentOrder: true, items: true },
        })
      : [];
    const ordersById = new Map(subOrders.map((order) => [order.id, order]));
    const orderedSubOrders = orderedIds
      .map(({ id }) => ordersById.get(id))
      .filter((order): order is NonNullable<typeof order> => Boolean(order));

    // Ambil detail toko untuk shopName secara batch/unik
    const shopIds = [...new Set(orderedSubOrders.map((so) => so.shopId))];
    const shopMap = await this.vendorContract.getShopsDetailsBatch(shopIds);

    let walletSummary: any = null;
    const filterShopId = targetShopId && targetShopId !== 'ALL' ? targetShopId : null;
    if (filterShopId) {
      const targetShop = await this.vendorContract.getShopById(filterShopId);
      walletSummary = targetShop?.wallet || null;
    }

    const data = orderedSubOrders.map((so) => {
      const grossAmount = new Decimal(so.subtotal.toString()).plus(
        so.shippingCost.toString(),
      );
      const commission = new Decimal(so.adminFeeAmount.toString());
      const netPayout = grossAmount.minus(commission);
      const isCompleted = so.status === 'COMPLETED';
      const isCancelled = ['CANCELLED', 'RETURNED'].includes(so.status);
      const settlementStatus = isCompleted ? 'SETTLED' : isCancelled ? 'CANCELLED' : 'IN_ESCROW';
      const shop = shopMap.get(so.shopId);

      const items = (so.items || []).map((it) => {
        const itemSub = Number(it.subtotal || 0);
        const orderSub = Number(so.subtotal || 0);
        const proportionalFee = orderSub > 0 ? (itemSub / orderSub) * Number(so.adminFeeAmount || 0) : 0;
        const feePercent = itemSub > 0 ? Number(((proportionalFee / itemSub) * 100).toFixed(1)) : 0;
        return {
          id: it.id,
          productId: it.productId,
          productName: it.productName,
          productImage: it.productImage,
          price: Number(it.price),
          quantity: it.quantity,
          subtotal: itemSub,
          adminFeePercent: feePercent,
          adminFeeAmount: proportionalFee,
        };
      });

      return {
        id: `LDG-${so.id.substring(so.id.length - 6).toUpperCase()}`,
        orderId: so.id,
        parentOrderId: so.parentOrderId,
        shopId: so.shopId,
        shopName: shop?.name || `Toko ${so.shopId}`,
        status: so.status,
        settlementStatus,
        subtotal: Number(so.subtotal),
        shippingCost: Number(so.shippingCost),
        grossAmount: grossAmount.toNumber(),
        commission: commission.toNumber(),
        netPayout: isCancelled ? 0 : netPayout.toNumber(),
        date: so.createdAt.toISOString(),
        items,
      };
    });

    const totalGross =
      Number(aggregate._sum.subtotal ?? 0) +
      Number(aggregate._sum.shippingCost ?? 0);
    const totalCommission = Number(aggregate._sum.adminFeeAmount ?? 0);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
        hasPrev: page > 1,
      },
      summary: {
        totalGross,
        totalCommission,
        totalPayout: totalGross - totalCommission,
        totalOrders: total,
        completedGross: Number(statusAggregates[0]?.completedGross || 0),
        completedCommission: Number(statusAggregates[0]?.completedCommission || 0),
        completedPayout: Number(statusAggregates[0]?.completedPayout || 0),
        escrowGross: Number(statusAggregates[0]?.escrowGross || 0),
        escrowCommission: Number(statusAggregates[0]?.escrowCommission || 0),
        escrowPayout: Number(statusAggregates[0]?.escrowPayout || 0),
        walletSummary,
        dailySales: dailySales.map((item) => ({
          date: item.date.toISOString().slice(0, 10),
          revenue: Number(item.revenue),
        })),
      },
    };
  }

  private normalizeReportDate(value: string, endOfDay: boolean): Date {
    const date = new Date(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      date.setUTCHours(
        endOfDay ? 23 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 999 : 0,
      );
    }
    return date;
  }

  /**
   * Mengambil data rekapitulasi keuangan & perpajakan per vendor (Admin & Finance view).
   */
  async getAdminVendorsSummary(query: AdminVendorsSummaryQueryDto) {
    const page = Number(query.page) > 0 ? Number(query.page) : 1;
    const limit = Number(query.limit) > 0 ? Math.min(Number(query.limit), 100) : 10;
    const skip = (page - 1) * limit;

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`so."paymentStatus" = 'PAID'`,
      Prisma.sql`so."status" NOT IN ('CANCELLED', 'RETURNED')`,
    ];

    if (query.startDate) {
      sqlConditions.push(
        Prisma.sql`so."createdAt" >= ${this.normalizeReportDate(query.startDate, false)}`,
      );
    }
    if (query.endDate) {
      sqlConditions.push(
        Prisma.sql`so."createdAt" <= ${this.normalizeReportDate(query.endDate, true)}`,
      );
    }

    const targetShopId = query.shopId || query.vendorId;
    if (targetShopId && targetShopId !== 'ALL') {
      sqlConditions.push(Prisma.sql`so."shopId" = ${targetShopId}`);
    }

    if (query.search?.trim()) {
      const shops = await this.vendorContract.searchShops(query.search.trim(), 200);
      const matchedShopIds = shops.map((s) => s.id);
      if (matchedShopIds.length === 0) {
        return {
          data: [],
          summary: {
            totalGross: 0,
            totalCommission: 0,
            totalPayout: 0,
            totalOrders: 0,
            totalVendors: 0,
          },
          meta: createPaginationMeta(0, page, limit),
        };
      }
      sqlConditions.push(
        Prisma.sql`so."shopId" IN (${Prisma.join(matchedShopIds)})`,
      );
    }

    const whereSql = Prisma.join(sqlConditions, ' AND ');

    const rawRows = await this.prisma.$queryRaw<
      Array<{
        shopId: string;
        totalOrders: number;
        totalGross: Prisma.Decimal;
        totalCommission: Prisma.Decimal;
        netPayout: Prisma.Decimal;
        completedOrdersCount: number;
        completedGross: Prisma.Decimal;
        completedCommission: Prisma.Decimal;
        completedNetPayout: Prisma.Decimal;
        escrowOrdersCount: number;
        escrowGross: Prisma.Decimal;
        escrowCommission: Prisma.Decimal;
        escrowNetPayout: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT 
        so."shopId",
        COUNT(so."id")::int AS "totalOrders",
        COALESCE(SUM(so."subtotal" + so."shippingCost"), 0)::numeric AS "totalGross",
        COALESCE(SUM(so."adminFeeAmount"), 0)::numeric AS "totalCommission",
        COALESCE(SUM(so."subtotal" + so."shippingCost" - so."adminFeeAmount"), 0)::numeric AS "netPayout",
        COUNT(CASE WHEN so."status" = 'COMPLETED' THEN 1 END)::int AS "completedOrdersCount",
        COALESCE(SUM(CASE WHEN so."status" = 'COMPLETED' THEN (so."subtotal" + so."shippingCost") ELSE 0 END), 0)::numeric AS "completedGross",
        COALESCE(SUM(CASE WHEN so."status" = 'COMPLETED' THEN so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "completedCommission",
        COALESCE(SUM(CASE WHEN so."status" = 'COMPLETED' THEN (so."subtotal" + so."shippingCost" - so."adminFeeAmount") ELSE 0 END), 0)::numeric AS "completedNetPayout",
        COUNT(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN 1 END)::int AS "escrowOrdersCount",
        COALESCE(SUM(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN (so."subtotal" + so."shippingCost") ELSE 0 END), 0)::numeric AS "escrowGross",
        COALESCE(SUM(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "escrowCommission",
        COALESCE(SUM(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN (so."subtotal" + so."shippingCost" - so."adminFeeAmount") ELSE 0 END), 0)::numeric AS "escrowNetPayout"
      FROM "sub_orders" so
      WHERE ${whereSql}
      GROUP BY so."shopId"
    `);

    const allShopIds = rawRows.map((r) => r.shopId);
    const shopMap = await this.vendorContract.getShopsDetailsBatch(allShopIds);

    let totalGrossPlatform = 0;
    let totalCommissionPlatform = 0;
    let totalPayoutPlatform = 0;
    let totalOrdersPlatform = 0;
    let totalCompletedGrossPlatform = 0;
    let totalCompletedCommissionPlatform = 0;
    let totalCompletedPayoutPlatform = 0;
    let totalEscrowGrossPlatform = 0;
    let totalEscrowCommissionPlatform = 0;
    let totalEscrowPayoutPlatform = 0;
    let totalWalletBalance = 0;
    let totalWalletFrozen = 0;
    let totalWalletEarnings = 0;
    let totalWalletWithdrawn = 0;

    const enrichedRows = rawRows.map((row) => {
      const gross = Number(row.totalGross || 0);
      const commission = Number(row.totalCommission || 0);
      const payout = Number(row.netPayout || 0);
      const orders = Number(row.totalOrders || 0);

      const compGross = Number(row.completedGross || 0);
      const compComm = Number(row.completedCommission || 0);
      const compPayout = Number(row.completedNetPayout || 0);

      const escGross = Number(row.escrowGross || 0);
      const escComm = Number(row.escrowCommission || 0);
      const escPayout = Number(row.escrowNetPayout || 0);

      totalGrossPlatform += gross;
      totalCommissionPlatform += commission;
      totalPayoutPlatform += payout;
      totalOrdersPlatform += orders;

      totalCompletedGrossPlatform += compGross;
      totalCompletedCommissionPlatform += compComm;
      totalCompletedPayoutPlatform += compPayout;
      totalEscrowGrossPlatform += escGross;
      totalEscrowCommissionPlatform += escComm;
      totalEscrowPayoutPlatform += escPayout;

      const shop = shopMap.get(row.shopId);
      if (shop?.wallet) {
        totalWalletBalance += Number(shop.wallet.balance || 0);
        totalWalletFrozen += Number(shop.wallet.frozenBalance || 0);
        totalWalletEarnings += Number(shop.wallet.totalEarnings || 0);
        totalWalletWithdrawn += Number(shop.wallet.totalWithdrawn || 0);
      }

      return {
        shopId: row.shopId,
        shopName: shop?.name || `Toko ${row.shopId}`,
        shopLogo: shop?.logoUrl || null,
        verificationStatus: shop?.verificationStatus || 'UNVERIFIED',
        status: shop?.status || 'ACTIVE_BASIC',
        totalOrders: orders,
        totalGross: gross,
        totalCommission: commission,
        netPayout: payout,
        completedOrdersCount: Number(row.completedOrdersCount || 0),
        completedGross: compGross,
        completedCommission: compComm,
        completedNetPayout: compPayout,
        escrowOrdersCount: Number(row.escrowOrdersCount || 0),
        escrowGross: escGross,
        escrowCommission: escComm,
        escrowNetPayout: escPayout,
        wallet: shop?.wallet || null,
      };
    });

    const sortField = query.sortBy || 'totalGross';
    const isAsc = query.sortOrder === 'asc';

    enrichedRows.sort((a, b) => {
      if (sortField === 'shopName') {
        return isAsc
          ? a.shopName.localeCompare(b.shopName)
          : b.shopName.localeCompare(a.shopName);
      }
      const valA = (a as any)[sortField] ?? 0;
      const valB = (b as any)[sortField] ?? 0;
      return isAsc ? valA - valB : valB - valA;
    });

    const total = enrichedRows.length;
    const paginated = enrichedRows.slice(skip, skip + limit).map((item, idx) => ({
      ...item,
      rank: skip + idx + 1,
    }));

    return {
      data: paginated,
      summary: {
        totalGross: totalGrossPlatform,
        totalCommission: totalCommissionPlatform,
        totalPayout: totalPayoutPlatform,
        totalOrders: totalOrdersPlatform,
        totalVendors: total,
        completedGross: totalCompletedGrossPlatform,
        completedCommission: totalCompletedCommissionPlatform,
        completedPayout: totalCompletedPayoutPlatform,
        escrowGross: totalEscrowGrossPlatform,
        escrowCommission: totalEscrowCommissionPlatform,
        escrowPayout: totalEscrowPayoutPlatform,
        walletSummary: {
          totalBalance: totalWalletBalance,
          totalFrozen: totalWalletFrozen,
          totalEarnings: totalWalletEarnings,
          totalWithdrawn: totalWalletWithdrawn,
        },
      },
      meta: createPaginationMeta(total, page, limit),
    };
  }

  /**
   * Ekspor data Rekapitulasi Keuangan Per Vendor ke format Excel (.xlsx) atau CSV
   */
  async exportAdminVendorsSummary(
    dto: ExportReportRequestDto,
  ): Promise<GeneratedReportResult> {
    const hasSelection = Array.isArray(dto.selectedIds) && dto.selectedIds.length > 0;

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`so."paymentStatus" = 'PAID'`,
      Prisma.sql`so."status" NOT IN ('CANCELLED', 'RETURNED')`,
    ];

    if (dto.startDate) {
      sqlConditions.push(
        Prisma.sql`so."createdAt" >= ${this.normalizeReportDate(dto.startDate, false)}`,
      );
    }
    if (dto.endDate) {
      sqlConditions.push(
        Prisma.sql`so."createdAt" <= ${this.normalizeReportDate(dto.endDate, true)}`,
      );
    }

    const targetShopId = dto.shopId || dto.vendorId;
    if (hasSelection) {
      sqlConditions.push(
        Prisma.sql`so."shopId" IN (${Prisma.join(dto.selectedIds!)})`,
      );
    } else {
      if (targetShopId && targetShopId !== 'ALL') {
        sqlConditions.push(Prisma.sql`so."shopId" = ${targetShopId}`);
      }
      if (dto.search?.trim()) {
        const shops = await this.vendorContract.searchShops(dto.search.trim(), 200);
        const matchedIds = shops.map((s) => s.id);
        if (matchedIds.length > 0) {
          sqlConditions.push(
            Prisma.sql`so."shopId" IN (${Prisma.join(matchedIds)})`,
          );
        } else {
          sqlConditions.push(Prisma.sql`1 = 0`);
        }
      }
    }

    const whereSql = Prisma.join(sqlConditions, ' AND ');

    const rawRows = await this.prisma.$queryRaw<
      Array<{
        shopId: string;
        totalOrders: number;
        totalGross: Prisma.Decimal;
        totalCommission: Prisma.Decimal;
        netPayout: Prisma.Decimal;
        completedOrdersCount: number;
        completedGross: Prisma.Decimal;
        completedCommission: Prisma.Decimal;
        completedNetPayout: Prisma.Decimal;
        escrowOrdersCount: number;
        escrowGross: Prisma.Decimal;
        escrowCommission: Prisma.Decimal;
        escrowNetPayout: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT 
        so."shopId",
        COUNT(so."id")::int AS "totalOrders",
        COALESCE(SUM(so."subtotal" + so."shippingCost"), 0)::numeric AS "totalGross",
        COALESCE(SUM(so."adminFeeAmount"), 0)::numeric AS "totalCommission",
        COALESCE(SUM(so."subtotal" + so."shippingCost" - so."adminFeeAmount"), 0)::numeric AS "netPayout",
        COUNT(CASE WHEN so."status" = 'COMPLETED' THEN 1 END)::int AS "completedOrdersCount",
        COALESCE(SUM(CASE WHEN so."status" = 'COMPLETED' THEN (so."subtotal" + so."shippingCost") ELSE 0 END), 0)::numeric AS "completedGross",
        COALESCE(SUM(CASE WHEN so."status" = 'COMPLETED' THEN so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "completedCommission",
        COALESCE(SUM(CASE WHEN so."status" = 'COMPLETED' THEN (so."subtotal" + so."shippingCost" - so."adminFeeAmount") ELSE 0 END), 0)::numeric AS "completedNetPayout",
        COUNT(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN 1 END)::int AS "escrowOrdersCount",
        COALESCE(SUM(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN (so."subtotal" + so."shippingCost") ELSE 0 END), 0)::numeric AS "escrowGross",
        COALESCE(SUM(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "escrowCommission",
        COALESCE(SUM(CASE WHEN so."status" IN ('PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION') THEN (so."subtotal" + so."shippingCost" - so."adminFeeAmount") ELSE 0 END), 0)::numeric AS "escrowNetPayout"
      FROM "sub_orders" so
      WHERE ${whereSql}
      GROUP BY so."shopId"
      ORDER BY SUM(so."subtotal" + so."shippingCost") DESC
      LIMIT 5000
    `);

    const allShopIds = rawRows.map((r) => r.shopId);
    const shopMap = await this.vendorContract.getShopsDetailsBatch(allShopIds);

    const formattedData = rawRows.map((row, index) => {
      const shop = shopMap.get(row.shopId);
      return {
        rank: index + 1,
        shopId: row.shopId,
        shopName: shop?.name || `Toko ${row.shopId}`,
        verificationStatus: shop?.verificationStatus || 'UNVERIFIED',
        totalOrders: Number(row.totalOrders || 0),
        totalGross: Number(row.totalGross || 0),
        totalCommission: Number(row.totalCommission || 0),
        netPayout: Number(row.netPayout || 0),
        completedOrdersCount: Number(row.completedOrdersCount || 0),
        completedNetPayout: Number(row.completedNetPayout || 0),
        escrowOrdersCount: Number(row.escrowOrdersCount || 0),
        escrowNetPayout: Number(row.escrowNetPayout || 0),
        walletBalance: shop?.wallet ? Number(shop.wallet.balance || 0) : 0,
        walletWithdrawn: shop?.wallet ? Number(shop.wallet.totalWithdrawn || 0) : 0,
      };
    });

    let periodLabel = 'Semua Periode';
    if (dto.startDate || dto.endDate) {
      periodLabel = `${dto.startDate || 'Awal'} s/d ${dto.endDate || 'Sekarang'}`;
    }

    const title = dto.title || 'Laporan Rekapitulasi Keuangan Per Vendor';
    const scopeLabel = hasSelection
      ? `Cakupan: ${formattedData.length} Vendor Terpilih`
      : `Cakupan: Seluruh Vendor Aktif (${formattedData.length} Vendor)`;

    const subtitle = dto.subtitle || `${scopeLabel} • Periode: ${periodLabel}`;

    const columns: ReportColumnConfig[] = [
      { key: 'rank', header: 'No', width: 8, align: 'center', format: 'number' },
      { key: 'shopId', header: 'ID Toko', width: 28, align: 'left', format: 'string' },
      { key: 'shopName', header: 'Nama Toko / Vendor', width: 32, align: 'left', format: 'string' },
      { key: 'verificationStatus', header: 'Status Verifikasi', width: 18, align: 'center', format: 'string' },
      { key: 'totalOrders', header: 'Pesanan Lunas', width: 16, align: 'right', format: 'number' },
      { key: 'totalGross', header: 'Total GMV / Omset (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'totalCommission', header: 'Komisi Platform (Rp)', width: 20, align: 'right', format: 'currency' },
      { key: 'completedNetPayout', header: 'Hak Bersih Sudah Cair (Rp)', width: 24, align: 'right', format: 'currency' },
      { key: 'escrowNetPayout', header: 'Tertahan di Escrow (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'walletBalance', header: 'Saldo Dompet Aktif (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'walletWithdrawn', header: 'Total Sudah Ditarik (Rp)', width: 22, align: 'right', format: 'currency' },
    ];

    return this.reportExporterService.buildReportBuffer({
      title,
      subtitle,
      columns,
      data: formattedData,
      format: dto.format || 'xlsx',
      sheetName: 'Rekap Keuangan Vendor',
      filenamePrefix: 'laporan-keuangan-vendor-platform',
    });
  }

  /**
   * Ekspor data Buku Besar Transaksi (Ledger) ke format Excel (.xlsx) atau CSV
   */
  async exportAdminLedgerReports(
    dto: ExportReportRequestDto,
  ): Promise<GeneratedReportResult> {
    const hasSelection = Array.isArray(dto.selectedIds) && dto.selectedIds.length > 0;
    const where: Prisma.SubOrderWhereInput = {
      paymentStatus: 'PAID',
    };

    if (hasSelection) {
      where.id = { in: dto.selectedIds };
    } else {
      if (dto.status && dto.status.length > 0) {
        where.status = { in: dto.status as Prisma.EnumSubOrderStatusFilter['in'] };
      } else {
        where.status = { notIn: ['CANCELLED', 'RETURNED'] };
      }
      const vendorId = dto.vendorId || dto.shopId;
      if (vendorId && vendorId !== 'ALL') {
        where.shopId = vendorId;
      }
      if (dto.startDate || dto.endDate) {
        where.createdAt = {
          ...(dto.startDate
            ? { gte: this.normalizeReportDate(dto.startDate, false) }
            : {}),
          ...(dto.endDate
            ? { lte: this.normalizeReportDate(dto.endDate, true) }
            : {}),
        };
      }
      if (dto.search?.trim()) {
        const search = dto.search.trim();
        where.OR = [
          { id: { contains: search, mode: 'insensitive' } },
          { parentOrderId: { contains: search, mode: 'insensitive' } },
        ];
      }
    }

    const subOrders = await this.prisma.subOrder.findMany({
      where,
      take: 5000,
      orderBy: { createdAt: 'desc' },
      include: { parentOrder: true },
    });

    const shopIds = [...new Set(subOrders.map((s) => s.shopId))];
    const shopMap = await this.vendorContract.getShopsDetailsBatch(shopIds);

    const formattedData = subOrders.map((so, index) => {
      const grossAmount = Number(so.subtotal) + Number(so.shippingCost);
      const commission = Number(so.adminFeeAmount);
      const netPayout = grossAmount - commission;
      const shop = shopMap.get(so.shopId);
      const isCompleted = so.status === 'COMPLETED';
      const isCancelled = ['CANCELLED', 'RETURNED'].includes(so.status);
      const settlementStatus = isCompleted ? 'Sudah Cair ke Dompet' : isCancelled ? 'Batal / Tidak Cair' : 'Tertahan di Escrow';

      return {
        no: index + 1,
        id: `LDG-${so.id.substring(so.id.length - 6).toUpperCase()}`,
        orderId: so.id,
        parentOrderId: so.parentOrderId,
        shopName: shop?.name || `Toko ${so.shopId}`,
        createdAt: so.createdAt ? new Date(so.createdAt).toLocaleString('id-ID') : '-',
        subtotal: Number(so.subtotal),
        shippingCost: Number(so.shippingCost),
        grossAmount,
        commission,
        netPayout: isCancelled ? 0 : netPayout,
        status: so.status,
        settlementStatus,
      };
    });

    let periodLabel = 'Semua Periode';
    if (dto.startDate || dto.endDate) {
      periodLabel = `${dto.startDate || 'Awal'} s/d ${dto.endDate || 'Sekarang'}`;
    }

    const title = dto.title || 'Laporan Buku Besar Transaksi (Ledger)';
    const scopeLabel = hasSelection
      ? `Cakupan: ${formattedData.length} Transaksi Terpilih`
      : `Cakupan: Seluruh Transaksi Hasil Filter (${formattedData.length} Transaksi)`;

    const subtitle = dto.subtitle || `${scopeLabel} • Periode: ${periodLabel}`;

    const columns: ReportColumnConfig[] = [
      { key: 'no', header: 'No', width: 8, align: 'center', format: 'number' },
      { key: 'id', header: 'ID Ledger', width: 20, align: 'center', format: 'string' },
      { key: 'orderId', header: 'ID Pesanan (SubOrder)', width: 28, align: 'left', format: 'string' },
      { key: 'parentOrderId', header: 'ID Pesanan Induk', width: 28, align: 'left', format: 'string' },
      { key: 'shopName', header: 'Nama Toko / Vendor', width: 28, align: 'left', format: 'string' },
      { key: 'createdAt', header: 'Waktu Transaksi', width: 22, align: 'center', format: 'string' },
      { key: 'subtotal', header: 'Subtotal Produk (Rp)', width: 20, align: 'right', format: 'currency' },
      { key: 'shippingCost', header: 'Ongkos Kirim (Rp)', width: 18, align: 'right', format: 'currency' },
      { key: 'grossAmount', header: 'Nilai Bruto / GMV (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'commission', header: 'Komisi Platform (Rp)', width: 20, align: 'right', format: 'currency' },
      { key: 'netPayout', header: 'Net Payout Toko (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'status', header: 'Status Pesanan', width: 16, align: 'center', format: 'string' },
      { key: 'settlementStatus', header: 'Status Pencairan', width: 22, align: 'center', format: 'string' },
    ];

    return this.reportExporterService.buildReportBuffer({
      title,
      subtitle,
      columns,
      data: formattedData,
      format: dto.format || 'xlsx',
      sheetName: 'Buku Besar Transaksi',
      filenamePrefix: 'laporan-ledger-transaksi-platform',
    });
  }

  /**
   * Mengambil data Produk Terlaris untuk Admin (lintas seluruh platform atau difilter per toko)
   */
  async getAdminTopProducts(query: AdminTopProductsQueryDto) {
    const page = Number(query.page) > 0 ? Number(query.page) : 1;
    const limit = Number(query.limit) > 0 ? Math.min(Number(query.limit), 100) : 10;
    const skip = (page - 1) * limit;

    let start: Date | undefined;
    let end: Date | undefined;

    if (query.startDate || query.endDate) {
      start = query.startDate ? this.normalizeReportDate(query.startDate, false) : undefined;
      end = query.endDate ? this.normalizeReportDate(query.endDate, true) : undefined;
    } else if (query.period === '7d') {
      start = new Date();
      start.setDate(start.getDate() - 6);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    } else if (query.period === '30d') {
      start = new Date();
      start.setDate(start.getDate() - 29);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    } else if (query.period === 'this_month') {
      const now = new Date();
      start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    } else if (query.period === 'all') {
      start = undefined;
      end = undefined;
    } else {
      start = new Date();
      start.setDate(start.getDate() - 29);
      start.setUTCHours(0, 0, 0, 0);
      end = new Date();
      end.setUTCHours(23, 59, 59, 999);
    }

    const validStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
      'COMPLETED',
    ];

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`so."status" IN (${Prisma.join(validStatuses)})`,
    ];

    const targetShopId = query.shopId || (query as any).vendorId;
    if (targetShopId && targetShopId !== 'ALL') {
      sqlConditions.push(Prisma.sql`so."shopId" = ${targetShopId}`);
    }

    if (start) {
      sqlConditions.push(Prisma.sql`so."createdAt" >= ${start}`);
    }
    if (end) {
      sqlConditions.push(Prisma.sql`so."createdAt" <= ${end}`);
    }
    if (query.search?.trim()) {
      sqlConditions.push(
        Prisma.sql`soi."productName" ILIKE ${'%' + query.search.trim() + '%'}`,
      );
    }

    const whereSql = Prisma.join(sqlConditions, ' AND ');

    const sortColumns: Record<string, string> = {
      totalSold: 'SUM(soi."quantity")',
      totalRevenue: 'SUM(soi."subtotal")',
      totalOrders: 'COUNT(DISTINCT so."id")',
    };
    const orderExpr = Prisma.raw(
      sortColumns[query.sortBy ?? 'totalSold'] ?? 'SUM(soi."quantity")',
    );
    const dirExpr = Prisma.raw(query.sortOrder === 'asc' ? 'ASC' : 'DESC');

    const [rows, summaryRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          productId: string;
          productName: string;
          productImage: string | null;
          shopId: string;
          totalSold: number;
          totalRevenue: Prisma.Decimal;
          estimatedCommission: Prisma.Decimal;
          totalOrders: number;
          averagePrice: Prisma.Decimal;
        }>
      >(Prisma.sql`
        SELECT
          soi."productId",
          MAX(soi."productName") AS "productName",
          MAX(soi."productImage") AS "productImage",
          MAX(so."shopId") AS "shopId",
          SUM(soi."quantity")::int AS "totalSold",
          SUM(soi."subtotal")::numeric AS "totalRevenue",
          COALESCE(SUM(CASE WHEN so."subtotal" > 0 THEN (soi."subtotal" / so."subtotal") * so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "estimatedCommission",
          COUNT(DISTINCT so."id")::int AS "totalOrders",
          ROUND(AVG(soi."price"), 2)::numeric AS "averagePrice"
        FROM "sub_order_items" soi
        JOIN "sub_orders" so ON so."id" = soi."subOrderId"
        WHERE ${whereSql}
        GROUP BY soi."productId"
        ORDER BY ${orderExpr} ${dirExpr}, soi."productId" ASC
        LIMIT ${limit} OFFSET ${skip}
      `),
      this.prisma.$queryRaw<
        Array<{
          uniqueProductsCount: number;
          totalUnitsSold: number;
          totalRevenue: Prisma.Decimal;
          totalCommission: Prisma.Decimal;
        }>
      >(Prisma.sql`
        SELECT
          COUNT(DISTINCT soi."productId")::int AS "uniqueProductsCount",
          COALESCE(SUM(soi."quantity"), 0)::int AS "totalUnitsSold",
          COALESCE(SUM(soi."subtotal"), 0)::numeric AS "totalRevenue",
          COALESCE(SUM(CASE WHEN so."subtotal" > 0 THEN (soi."subtotal" / so."subtotal") * so."adminFeeAmount" ELSE 0 END), 0)::numeric AS "totalCommission"
        FROM "sub_order_items" soi
        JOIN "sub_orders" so ON so."id" = soi."subOrderId"
        WHERE ${whereSql}
      `),
    ]);

    const summaryData = summaryRows[0] || {
      uniqueProductsCount: 0,
      totalUnitsSold: 0,
      totalRevenue: new Prisma.Decimal(0),
      totalCommission: new Prisma.Decimal(0),
    };

    const total = Number(summaryData.uniqueProductsCount || 0);
    const totalPlatformRev = Number(summaryData.totalRevenue || 0);

    const productIds = rows.map((r) => r.productId);
    const productMap =
      productIds.length > 0 && this.productContract?.getProductsBatch
        ? await this.productContract.getProductsBatch(productIds)
        : new Map();

    const shopIds = [...new Set(rows.map((r) => r.shopId))];
    const shopMap = await this.vendorContract.getShopsDetailsBatch(shopIds);

    const data = rows.map((row, index) => {
      const product = productMap.get(row.productId);
      const shop = shopMap.get(row.shopId);
      const grossRev = Number(row.totalRevenue || 0);
      const comm = Number(row.estimatedCommission || 0);
      const netRev = Math.max(0, grossRev - comm);
      const share = totalPlatformRev > 0 ? Number(((grossRev / totalPlatformRev) * 100).toFixed(1)) : 0;

      return {
        rank: skip + index + 1,
        productId: row.productId,
        productName: product?.name || row.productName || 'Produk',
        productImage:
          product?.images?.[0]?.url ||
          row.productImage ||
          null,
        slug: product?.slug || undefined,
        shopId: row.shopId,
        shopName: shop?.name || `Toko ${row.shopId}`,
        category: {
          id: product?.category?.id || '',
          name: product?.category?.name || 'Kategori Umum',
        },
        currentPrice: Number(product?.price ?? row.averagePrice ?? 0),
        currentStock: Number(product?.stock ?? 0),
        isActive: Boolean(product?.isActive ?? true),
        totalSold: Number(row.totalSold || 0),
        grossRevenue: grossRev,
        totalRevenue: grossRev,
        estimatedCommission: comm,
        netRevenue: netRev,
        revenueSharePercent: share,
        totalOrders: Number(row.totalOrders || 0),
        averagePrice: Number(row.averagePrice || 0),
      };
    });

    return {
      data,
      summary: {
        totalUnitsSold: Number(summaryData.totalUnitsSold || 0),
        totalRevenue: totalPlatformRev,
        totalGrossRevenue: totalPlatformRev,
        totalCommission: Number((summaryData as any).totalCommission || 0),
        totalNetRevenue: Math.max(0, totalPlatformRev - Number((summaryData as any).totalCommission || 0)),
        uniqueProductsCount: total,
      },
      meta: createPaginationMeta(total, page, limit),
    };
  }

  /**
   * Ekspor data Produk Terlaris untuk Admin ke format Excel (.xlsx) atau CSV
   */
  async exportAdminTopProducts(
    dto: ExportReportRequestDto,
  ): Promise<GeneratedReportResult> {
    const hasSelection = Array.isArray(dto.selectedIds) && dto.selectedIds.length > 0;

    const validStatuses = [
      'PAID',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'DELIVERED',
      'COMPLETED',
    ];

    const sqlConditions: Prisma.Sql[] = [
      Prisma.sql`so."status" IN (${Prisma.join(validStatuses)})`,
    ];

    const targetShopId = dto.shopId || dto.vendorId;
    if (targetShopId && targetShopId !== 'ALL') {
      sqlConditions.push(Prisma.sql`so."shopId" = ${targetShopId}`);
    }

    if (dto.startDate) {
      sqlConditions.push(
        Prisma.sql`so."createdAt" >= ${this.normalizeReportDate(dto.startDate, false)}`,
      );
    }
    if (dto.endDate) {
      sqlConditions.push(
        Prisma.sql`so."createdAt" <= ${this.normalizeReportDate(dto.endDate, true)}`,
      );
    }

    if (hasSelection) {
      sqlConditions.push(
        Prisma.sql`soi."productId" IN (${Prisma.join(dto.selectedIds!)})`,
      );
    } else if (dto.search?.trim()) {
      sqlConditions.push(
        Prisma.sql`soi."productName" ILIKE ${'%' + dto.search.trim() + '%'}`,
      );
    }

    const whereSql = Prisma.join(sqlConditions, ' AND ');

    const rows = await this.prisma.$queryRaw<
      Array<{
        productId: string;
        productName: string;
        shopId: string;
        totalSold: number;
        totalRevenue: Prisma.Decimal;
        totalOrders: number;
        averagePrice: Prisma.Decimal;
      }>
    >(Prisma.sql`
      SELECT
        soi."productId",
        MAX(soi."productName") AS "productName",
        MAX(so."shopId") AS "shopId",
        SUM(soi."quantity")::int AS "totalSold",
        SUM(soi."subtotal")::numeric AS "totalRevenue",
        COUNT(DISTINCT so."id")::int AS "totalOrders",
        ROUND(AVG(soi."price"), 2)::numeric AS "averagePrice"
      FROM "sub_order_items" soi
      JOIN "sub_orders" so ON so."id" = soi."subOrderId"
      WHERE ${whereSql}
      GROUP BY soi."productId"
      ORDER BY SUM(soi."quantity") DESC
      LIMIT 5000
    `);

    const productIds = rows.map((r) => r.productId);
    const productMap =
      productIds.length > 0 && this.productContract?.getProductsBatch
        ? await this.productContract.getProductsBatch(productIds)
        : new Map();

    const shopIds = [...new Set(rows.map((r) => r.shopId))];
    const shopMap = await this.vendorContract.getShopsDetailsBatch(shopIds);

    const formattedData = rows.map((row, index) => {
      const product = productMap.get(row.productId);
      const shop = shopMap.get(row.shopId);
      return {
        rank: index + 1,
        productName: product?.name || row.productName || 'Produk',
        shopName: shop?.name || `Toko ${row.shopId}`,
        categoryName: product?.category?.name || 'Kategori Umum',
        totalSold: Number(row.totalSold || 0),
        totalRevenue: Number(row.totalRevenue || 0),
        totalOrders: Number(row.totalOrders || 0),
        averagePrice: Number(row.averagePrice || 0),
        currentStock: Number(product?.stock ?? 0),
        status: (product?.isActive ?? true) ? 'Aktif' : 'Nonaktif',
      };
    });

    let periodLabel = 'Semua Periode';
    if (dto.startDate || dto.endDate) {
      periodLabel = `${dto.startDate || 'Awal'} s/d ${dto.endDate || 'Sekarang'}`;
    }

    const title = dto.title || 'Laporan Produk Terlaris Platform';
    const scopeLabel = hasSelection
      ? `Cakupan: ${formattedData.length} Produk Terpilih`
      : `Cakupan: Seluruh Produk Terlaris (${formattedData.length} Produk)`;

    const subtitle = dto.subtitle || `${scopeLabel} • Periode: ${periodLabel}`;

    const columns: ReportColumnConfig[] = [
      { key: 'rank', header: 'No', width: 8, align: 'center', format: 'number' },
      { key: 'productName', header: 'Nama Produk', width: 36, align: 'left', format: 'string' },
      { key: 'shopName', header: 'Toko Pemilik', width: 28, align: 'left', format: 'string' },
      { key: 'categoryName', header: 'Kategori', width: 22, align: 'left', format: 'string' },
      { key: 'totalSold', header: 'Unit Terjual', width: 14, align: 'right', format: 'number' },
      { key: 'totalRevenue', header: 'Total Omset (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'totalOrders', header: 'Jumlah Pesanan', width: 16, align: 'right', format: 'number' },
      { key: 'averagePrice', header: 'Harga Rata-Rata (Rp)', width: 22, align: 'right', format: 'currency' },
      { key: 'currentStock', header: 'Stok Terkini', width: 14, align: 'right', format: 'number' },
      { key: 'status', header: 'Status', width: 14, align: 'center', format: 'string' },
    ];

    return this.reportExporterService.buildReportBuffer({
      title,
      subtitle,
      columns,
      data: formattedData,
      format: dto.format || 'xlsx',
      sheetName: 'Produk Terlaris',
      filenamePrefix: 'laporan-produk-terlaris-platform',
    });
  }

  /**
   * Tandai ParentOrder sebagai PAID (dipanggil oleh Payment Service setelah pembayaran lunas).
   * Semua SubOrder juga diupdate ke PAID.
   * Publish event 'payment.success' ke Kafka → didengar product-catalog & vendor-service.
   */
  async markParentOrderAsPaid(
    parentOrderId: string,
  ): Promise<ParentOrderResponseDto> {
    const parentOrder = await this.prisma.parentOrder.update({
      where: { id: parentOrderId },
      data: {
        status: 'PAID',
        paymentStatus: 'PAID',
        subOrders: {
          updateMany: {
            where: {
              parentOrderId,
              status: { notIn: ['CANCELLED', 'RETURNED'] },
            },
            data: { status: 'PAID', paymentStatus: 'PAID' },
          },
        },
      },
      include: { subOrders: { include: { items: true } } },
    });

    // Publish event 'payment.success' → product-catalog-service (potong stok) & vendor-service (notifikasi)
    this.eventEmitter.emit('payment.success', {
      parentOrderId: parentOrder.id,
      userId: parentOrder.userId,
      totalAmount: parentOrder.totalAmount.toString(),
      timestamp: new Date().toISOString(),
    });

    // Emit order.paid for each sub-order (Sangat Krusial untuk vendor-service wallet)
    for (const subOrder of parentOrder.subOrders) {
      this.eventEmitter.emit('order.paid', {
        orderId: subOrder.id,
        amount: Number(subOrder.totalAmount.toString()),
        shopId: subOrder.shopId,
      });
    }

    return this.formatParentOrderResponse(parentOrder);
  }

  /**
   * Pembeli menyelesaikan sub-order (konfirmasi barang diterima).
   * Menetapkan status ke COMPLETED, memperbarui status ParentOrder jika semua SubOrder selesai,
   * serta memicu Kafka suborder.completed untuk settlement wallet vendor dan hak ulasan review-service.
   * Bersifat idempoten: jika sudah COMPLETED, mengembalikan data tanpa melempar error 400.
   */
  async markSubOrderAsCompleted(
    subOrderId: string,
    userId?: string,
    requestingUser?: {
      id: string;
      roles?: string[];
      global_permissions?: string[];
    },
  ): Promise<SubOrderResponseDto> {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { items: true, parentOrder: true, dispute: true },
    });

    if (!subOrder) {
      throw new NotFoundException('SubOrder tidak ditemukan');
    }

    if (userId) {
      const isOwner =
        subOrder.userId === userId || subOrder.parentOrder?.userId === userId;
      const isAdmin =
        requestingUser?.roles?.includes('admin') ||
        requestingUser?.roles?.includes('superadmin') ||
        requestingUser?.global_permissions?.includes('order:manage_all');
      if (!isOwner && !isAdmin) {
        throw new ForbiddenException(
          'Akses ditolak: Anda tidak memiliki izin untuk menyelesaikan pesanan ini',
        );
      }
    }

    // IDEMPOTENCY: Jika SubOrder sudah berstatus COMPLETED, kembalikan data saat ini tanpa melempar exception 400
    if (subOrder.status === ('COMPLETED' as any)) {
      return this.formatSubOrderResponse(subOrder);
    }

    if (['PENDING', 'CANCELLED'].includes(subOrder.status)) {
      throw new BadRequestException(
        `Pesanan tidak dapat diselesaikan pada status ${subOrder.status}`,
      );
    }

    // Update status SubOrder ke COMPLETED
    const updatedSubOrder = await this.prisma.subOrder.update({
      where: { id: subOrderId },
      data: { status: 'COMPLETED' as any },
      include: { items: true, parentOrder: true, dispute: true },
    });

    // ParentOrder completion cascade: Jika semua sub-order di invoice ini sudah COMPLETED/CANCELLED,
    // tandai ParentOrder sebagai COMPLETED (Sesuai docs/order-service-docs/02-business-flows.md Section 4)
    if (updatedSubOrder.parentOrderId) {
      const activePendingSubOrders = await this.prisma.subOrder.findMany({
        where: {
          parentOrderId: updatedSubOrder.parentOrderId,
          id: { not: subOrderId },
          status: { notIn: ['COMPLETED' as any, 'CANCELLED'] },
        },
      });

      if (activePendingSubOrders.length === 0) {
        await this.prisma.parentOrder.update({
          where: { id: updatedSubOrder.parentOrderId },
          data: { status: 'COMPLETED' },
        });
      }
    }

    // Hitung net amount untuk penjual: subtotal + ongkir - admin fee
    const netAmount = new Decimal(updatedSubOrder.subtotal.toString())
      .plus(updatedSubOrder.shippingCost.toString())
      .minus(updatedSubOrder.adminFeeAmount.toString());

    // Publish event 'suborder.completed' → vendor-service & notification-service
    try {
      let shopDetails: any = null;
      try {
        shopDetails = await this.vendorContract.getShopDetails(
          updatedSubOrder.shopId,
        );
      } catch (e) {
        // Fallback
      }

      await this.eventEmitter.emitAsync('suborder.completed', {
        subOrderId: updatedSubOrder.id,
        parentOrderId: updatedSubOrder.parentOrderId,
        shopId: updatedSubOrder.shopId,
        shopName: shopDetails?.name || 'Toko Larisin',
        userId: updatedSubOrder.userId || updatedSubOrder.parentOrder?.userId,
        customerName: updatedSubOrder.parentOrder?.customerName,
        customerEmail: updatedSubOrder.parentOrder?.customerEmail,
        vendorEmail:
          (shopDetails as any)?.userEmail || (shopDetails as any)?.email,
        items: updatedSubOrder.items.map((item) => ({
          productId: item.productId,
          productName: item.productName,
          productImageUrl: (item as any).productImage || null,
          quantity: item.quantity,
          price: Number(item.price.toString()),
        })),
        productSubtotal: updatedSubOrder.subtotal.toString(),
        shippingCost: updatedSubOrder.shippingCost.toString(),
        adminFeePercent: updatedSubOrder.adminFeePercent.toString(),
        adminFeeAmount: updatedSubOrder.adminFeeAmount.toString(),
        netAmount: netAmount.toString(),
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      this.logger.warn(
        `Failed to publish Kafka event for suborder completion: ${err?.message}`,
      );
    }

    return this.formatSubOrderResponse(updatedSubOrder);
  }

  /**
   * Alur Komplain & Pengembalian Dana/Barang Standar E-Commerce 2026 (Shopee & Tokopedia Parity)
   * Pembeli mengajukan komplain saat barang tiba (DELIVERED) atau dalam masa garansi perlindungan (COMPLETED)
   */
  async requestSubOrderDispute(
    userId: string,
    subOrderId: string,
    dto: CreateSubOrderDisputeDto,
  ): Promise<SubOrderResponseDto> {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { parentOrder: true, items: true, dispute: true },
    });

    if (!subOrder) {
      throw new NotFoundException('SubOrder tidak ditemukan');
    }

    if (subOrder.userId !== userId && subOrder.parentOrder?.userId !== userId) {
      throw new ForbiddenException('Akses ditolak: Anda bukan pemilik pesanan ini');
    }

    // Hanya pesanan DELIVERED atau COMPLETED yang dapat diajukan komplain/retur
    if (!['DELIVERED', 'COMPLETED'].includes(subOrder.status)) {
      throw new BadRequestException(
        `Komplain hanya dapat diajukan ketika pesanan telah sampai (DELIVERED) atau selesai (COMPLETED). Status saat ini: ${subOrder.status}`,
      );
    }

    // Jika COMPLETED, periksa apakah masih dalam masa Garansi Perlindungan Marketplace (7 hari kalender)
    if (subOrder.status === 'COMPLETED') {
      const completedTime =
        subOrder.updatedAt instanceof Date
          ? subOrder.updatedAt.getTime()
          : new Date(subOrder.updatedAt).getTime();
      const diffDays = (Date.now() - completedTime) / (1000 * 60 * 60 * 24);
      if (diffDays > 7) {
        throw new BadRequestException(
          'Masa Garansi Perlindungan Larisin (7 hari setelah pesanan selesai) telah berakhir untuk pesanan ini.',
        );
      }
    }

    // Cek apakah sudah ada dispute aktif
    if (
      subOrder.dispute &&
      !['CANCELLED_BY_BUYER', 'RESOLVED_REJECTED'].includes(subOrder.dispute.status)
    ) {
      throw new BadRequestException(
        `Komplain untuk pesanan ini sudah diajukan sebelumnya dan saat ini berstatus: ${subOrder.dispute.status}`,
      );
    }

    // Hitung nominal buyerPaidAmount untuk suborder ini (harga barang + ongkir - diskon proporsional)
    const subtotalDec = new Decimal(subOrder.subtotal?.toString() || '0');
    const shippingDec = new Decimal(subOrder.shippingCost?.toString() || '0');
    let allocatedDiscount = 0;
    if ((subOrder as any).discountAmount !== undefined && (subOrder as any).discountAmount !== null) {
      allocatedDiscount = Number((subOrder as any).discountAmount);
    } else if (subOrder.parentOrder?.discountAmount) {
      const parentDiscount = Number(subOrder.parentOrder.discountAmount);
      const parentSubtotal = Number(subOrder.parentOrder.subtotal || 0);
      allocatedDiscount =
        parentSubtotal > 0
          ? Math.round((subtotalDec.toNumber() / parentSubtotal) * parentDiscount)
          : parentDiscount;
    }
    const maxRefund = Math.max(
      0,
      subtotalDec.plus(shippingDec).minus(allocatedDiscount).toNumber(),
    );

    const rawRequested =
      dto.requestedRefundAmount && dto.requestedRefundAmount > 0
        ? dto.requestedRefundAmount
        : (dto as any).requestedAmount && (dto as any).requestedAmount > 0
        ? (dto as any).requestedAmount
        : maxRefund;
    const requestedAmount = Math.min(rawRequested, maxRefund);

    const reasonCode = dto.reasonCode || dto.reason || 'OTHER';
    const reasonDesc =
      dto.reasonDescription ||
      (dto as any).description ||
      dto.reason ||
      dto.reasonCode ||
      'Barang tidak sesuai / kendala produk';
    const evidenceImages =
      dto.evidenceImageUrls && dto.evidenceImageUrls.length > 0
        ? dto.evidenceImageUrls
        : (dto as any).evidenceImages || [];
    const sellerDeadline = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000); // SLA 3x24 jam

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.subOrderDispute.upsert({
        where: { subOrderId },
        create: {
          subOrderId,
          userId,
          shopId: subOrder.shopId,
          solutionType: (dto.solutionType as any) || 'REFUND_ONLY',
          reasonCode: reasonCode,
          reasonDescription: reasonDesc,
          buyerNote: dto.buyerNote || null,
          refundAmount: new Decimal(requestedAmount),
          evidenceImageUrls: evidenceImages,
          evidenceVideoUrl: dto.evidenceVideoUrl || null,
          status: 'PENDING_SELLER_REVIEW',
          sellerResponseDeadline: sellerDeadline,
        },
        update: {
          solutionType: (dto.solutionType as any) || 'REFUND_ONLY',
          reasonCode: reasonCode,
          reasonDescription: reasonDesc,
          buyerNote: dto.buyerNote || null,
          refundAmount: new Decimal(requestedAmount),
          evidenceImageUrls: evidenceImages,
          evidenceVideoUrl: dto.evidenceVideoUrl || null,
          status: 'PENDING_SELLER_REVIEW',
          sellerResponseDeadline: sellerDeadline,
          sellerRejectReason: null,
          returnCourierName: null,
          returnTrackingNumber: null,
        },
      });

      return tx.subOrder.update({
        where: { id: subOrderId },
        data: { status: 'RETURN_REQUESTED' },
        include: { items: true, parentOrder: true, dispute: true },
      });
    });

    // Kirim notifikasi event ke seller dan buyer
    try {
      this.eventEmitter.emit('suborder.dispute_created', {
        subOrderId: updated.id,
        parentOrderId: updated.parentOrderId,
        shopId: updated.shopId,
        userId: updated.userId,
        reason: reasonDesc,
        refundAmount: requestedAmount,
        deadline: sellerDeadline.toISOString(),
      });
    } catch (e) {
      this.logger.warn(`Failed to emit suborder.dispute_created: ${(e as any)?.message}`);
    }

    return this.formatSubOrderResponse(updated);
  }

  async getSubOrderDispute(subOrderId: string, user: any) {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { dispute: true, parentOrder: true, items: true },
    });

    if (!subOrder || !subOrder.dispute) {
      throw new NotFoundException('Data komplain / retur untuk pesanan ini tidak ditemukan');
    }

    const isBuyer =
      subOrder.userId === user?.id || subOrder.parentOrder?.userId === user?.id;
    const isSeller = subOrder.shopId === user?.shopId;
    const isAdmin =
      user?.roles?.includes('admin') ||
      user?.roles?.includes('superadmin') ||
      user?.global_permissions?.includes('order:manage_all');

    if (!isBuyer && !isSeller && !isAdmin) {
      throw new ForbiddenException(
        'Akses ditolak: Anda tidak memiliki wewenang melihat komplain ini',
      );
    }

    return {
      subOrderId: subOrder.id,
      shopId: subOrder.shopId,
      dispute: subOrder.dispute,
      subOrder: this.formatSubOrderResponse(subOrder),
    };
  }

  async respondSubOrderDispute(
    user: any,
    subOrderId: string,
    dto: RespondSubOrderDisputeDto,
  ): Promise<SubOrderResponseDto> {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { dispute: true, parentOrder: true, items: true },
    });

    if (!subOrder || !subOrder.dispute) {
      throw new NotFoundException('Data komplain untuk pesanan ini tidak ditemukan');
    }

    const isSeller = subOrder.shopId === user?.shopId;
    const isAdmin =
      user?.roles?.includes('admin') ||
      user?.roles?.includes('superadmin') ||
      user?.global_permissions?.includes('order:manage_all');

    if (!isSeller && !isAdmin) {
      throw new ForbiddenException(
        'Akses ditolak: Hanya penjual toko atau admin yang berhak merespons komplain',
      );
    }

    if (subOrder.dispute.status !== 'PENDING_SELLER_REVIEW') {
      throw new BadRequestException(
        `Komplain tidak dalam status menunggu respons penjual (Status: ${subOrder.dispute.status})`,
      );
    }

    let nextStatus: SubOrderStatus = subOrder.status;
    let nextDisputeStatus: DisputeStatus = subOrder.dispute.status;
    const refundAmount = Number(subOrder.dispute.refundAmount);

    if (dto.action === 'ACCEPT' || dto.action === 'ACCEPT_REFUND') {
      // Penjual menyetujui pengembalian dana
      nextStatus = 'RETURNED';
      nextDisputeStatus = 'RESOLVED_REFUNDED';
    } else if (dto.action === 'ACCEPT_RETURN_GOODS') {
      // Penjual meminta barang fisik dikirim kembali terlebih dahulu
      nextStatus = 'RETURN_APPROVED';
      nextDisputeStatus = 'SELLER_APPROVED';
    } else if (dto.action === 'REJECT') {
      // Penjual menolak komplain -> dialihkan ke arbitrase admin
      nextStatus = 'DISPUTE_IN_MEDIATION';
      nextDisputeStatus = 'ADMIN_MEDIATION';
    } else {
      throw new BadRequestException(`Aksi '${dto.action}' tidak valid`);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.subOrderDispute.update({
        where: { subOrderId },
        data: {
          status: nextDisputeStatus,
          sellerRejectReason: dto.rejectReason || null,
          sellerCounterProofUrls: dto.counterProofUrls || [],
        },
      });

      return tx.subOrder.update({
        where: { id: subOrderId },
        data: {
          status: nextStatus,
          paymentStatus:
            nextStatus === 'RETURNED' ? 'REFUNDED' : subOrder.paymentStatus,
        },
        include: { items: true, parentOrder: true, dispute: true },
      });
    });

    if (nextStatus === 'RETURNED') {
      // Eksekusi Closed-Loop Refund via Payment Module
      try {
        this.eventEmitter.emit('suborder.cancelled_refund_required', {
          subOrderId: updated.id,
          parentOrderId: updated.parentOrderId,
          amount: refundAmount,
          reason: `Komplain retur disetujui: ${subOrder.dispute.reasonDescription}`,
        });
        this.eventEmitter.emit('suborder.returned', {
          subOrderId: updated.id,
          parentOrderId: updated.parentOrderId,
          shopId: updated.shopId,
          refundAmount,
        });
      } catch (err: any) {
        this.logger.warn(`Failed to trigger refund event: ${err?.message}`);
      }
    }

    return this.formatSubOrderResponse(updated);
  }

  async shipSubOrderReturn(
    userId: string,
    subOrderId: string,
    dto: ShipSubOrderReturnDto,
  ): Promise<SubOrderResponseDto> {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { dispute: true, parentOrder: true, items: true },
    });

    if (!subOrder || !subOrder.dispute) {
      throw new NotFoundException('Data komplain untuk pesanan ini tidak ditemukan');
    }

    if (subOrder.userId !== userId && subOrder.parentOrder?.userId !== userId) {
      throw new ForbiddenException('Akses ditolak: Anda bukan pemilik pesanan ini');
    }

    if (subOrder.dispute.status !== 'SELLER_APPROVED') {
      throw new BadRequestException('Pengembalian barang belum disetujui oleh penjual');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.subOrderDispute.update({
        where: { subOrderId },
        data: {
          status: 'BUYER_SHIPPED_BACK',
          returnCourierName: dto.courierName,
          returnTrackingNumber: dto.trackingNumber,
          returnShippedAt: new Date(),
        },
      });

      return tx.subOrder.update({
        where: { id: subOrderId },
        data: { status: 'RETURN_SHIPPED' },
        include: { items: true, parentOrder: true, dispute: true },
      });
    });

    return this.formatSubOrderResponse(updated);
  }

  async confirmSubOrderReturnReceived(
    user: any,
    subOrderId: string,
  ): Promise<SubOrderResponseDto> {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { dispute: true, parentOrder: true, items: true },
    });

    if (!subOrder || !subOrder.dispute) {
      throw new NotFoundException('Data komplain tidak ditemukan');
    }

    const isSeller = subOrder.shopId === user?.shopId;
    const isAdmin =
      user?.roles?.includes('admin') ||
      user?.roles?.includes('superadmin') ||
      user?.global_permissions?.includes('order:manage_all');

    if (!isSeller && !isAdmin) {
      throw new ForbiddenException(
        'Akses ditolak: Hanya penjual toko atau admin yang dapat mengonfirmasi penerimaan barang retur',
      );
    }

    if (subOrder.dispute.status !== 'BUYER_SHIPPED_BACK') {
      throw new BadRequestException('Barang retur belum dikirim oleh pembeli');
    }

    const refundAmount = Number(subOrder.dispute.refundAmount);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.subOrderDispute.update({
        where: { subOrderId },
        data: {
          status: 'RESOLVED_REFUNDED',
          returnReceivedAt: new Date(),
        },
      });

      return tx.subOrder.update({
        where: { id: subOrderId },
        data: {
          status: 'RETURNED',
          paymentStatus: 'REFUNDED',
        },
        include: { items: true, parentOrder: true, dispute: true },
      });
    });

    try {
      this.eventEmitter.emit('suborder.cancelled_refund_required', {
        subOrderId: updated.id,
        parentOrderId: updated.parentOrderId,
        amount: refundAmount,
        reason: `Barang retur telah diterima penjual: ${subOrder.dispute.reasonDescription}`,
      });
      this.eventEmitter.emit('suborder.returned', {
        subOrderId: updated.id,
        parentOrderId: updated.parentOrderId,
        shopId: updated.shopId,
        refundAmount,
      });
    } catch (err: any) {
      this.logger.warn(`Failed to trigger refund event: ${err?.message}`);
    }

    return this.formatSubOrderResponse(updated);
  }

  async mediateSubOrderDispute(
    adminUser: any,
    subOrderId: string,
    dto: MediateSubOrderDisputeDto,
  ): Promise<SubOrderResponseDto> {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { dispute: true, parentOrder: true, items: true },
    });

    if (!subOrder || !subOrder.dispute) {
      throw new NotFoundException('Data komplain tidak ditemukan');
    }

    const refundAmount = Number(subOrder.dispute.refundAmount);

    if (dto.winner === 'BUYER') {
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.subOrderDispute.update({
          where: { subOrderId },
          data: {
            status: 'RESOLVED_REFUNDED',
            adminNotes: dto.notes,
            arbitratedBy: adminUser?.id || 'admin',
            arbitratedAt: new Date(),
          },
        });

        return tx.subOrder.update({
          where: { id: subOrderId },
          data: {
            status: 'RETURNED',
            paymentStatus: 'REFUNDED',
          },
          include: { items: true, parentOrder: true, dispute: true },
        });
      });

      try {
        this.eventEmitter.emit('suborder.cancelled_refund_required', {
          subOrderId: updated.id,
          parentOrderId: updated.parentOrderId,
          amount: refundAmount,
          reason: `Keputusan Arbitrase Admin memenangkan pembeli: ${dto.notes || 'Disetujui'}`,
        });
        this.eventEmitter.emit('suborder.returned', {
          subOrderId: updated.id,
          parentOrderId: updated.parentOrderId,
          shopId: updated.shopId,
          refundAmount,
        });
      } catch (err: any) {
        this.logger.warn(`Failed to trigger refund event: ${err?.message}`);
      }

      return this.formatSubOrderResponse(updated);
    } else {
      // Memenangkan Penjual: selesaikan pesanan dan cairkan escrow
      await this.prisma.subOrderDispute.update({
        where: { subOrderId },
        data: {
          status: 'RESOLVED_REJECTED',
          adminNotes: dto.notes,
          arbitratedBy: adminUser?.id || 'admin',
          arbitratedAt: new Date(),
        },
      });

      return this.markSubOrderAsCompleted(subOrderId, undefined, adminUser);
    }
  }

  /**
   * Evaluasi SLA 3x24 Jam Otomatis (Standar Tokopedia & Shopee 2026)
   * Jika penjual tidak merespons komplain pembeli sebelum deadline, sistem otomatis menyetujui komplain demi perlindungan konsumen.
   */
  async evaluateExpiredDisputes() {
    try {
      const expiredDisputes = await this.prisma.subOrderDispute.findMany({
        where: {
          status: 'PENDING_SELLER_REVIEW',
          sellerResponseDeadline: { lte: new Date() },
        },
        include: { subOrder: true },
      });

      const results = [];
      for (const dispute of expiredDisputes) {
        try {
          this.logger.log(`[AutoApproveDispute] Auto approving dispute for suborder ${dispute.subOrderId} due to SLA timeout`);
          const action = dispute.solutionType === 'RETURN_AND_REFUND' ? 'ACCEPT_RETURN_GOODS' : 'ACCEPT_REFUND';
          const res = await this.respondSubOrderDispute(
            { roles: ['admin'], global_permissions: ['order:manage_all'] },
            dispute.subOrderId,
            {
              action,
              rejectReason: 'Disetujui otomatis oleh sistem karena batas waktu respon penjual (3x24 jam) telah berakhir.',
            },
          );
          results.push(res);
        } catch (err: any) {
          this.logger.error(`[AutoApproveDispute] Failed to auto-approve dispute ${dispute.subOrderId}: ${err?.message}`);
        }
      }
      return results;
    } catch (err: any) {
      this.logger.warn(`[AutoApproveDispute] Error in evaluateExpiredDisputes: ${err?.message}`);
      return [];
    }
  }

  // ========== Private Formatters ==========

  private async getVouchersMap(
    voucherIds: (string | null | undefined)[],
  ): Promise<Map<string, any>> {
    const validIds = Array.from(
      new Set(voucherIds.filter((id): id is string => Boolean(id))),
    );
    const map = new Map<string, any>();
    if (validIds.length === 0) {
      return map;
    }

    try {
      const dbVouchers = await this.prisma.voucher.findMany({
        where: { id: { in: validIds } },
      });
      for (const v of dbVouchers) {
        map.set(v.id, v);
      }
    } catch (err: any) {
      this.logger.warn(`Failed to fetch vouchers from DB: ${err?.message || err}`);
    }

    for (const id of validIds) {
      if (!map.has(id)) {
        const memV = this.inMemoryVouchers.find((v) => v.id === id);
        if (memV) {
          map.set(id, memV);
        }
      }
    }

    return map;
  }

  private formatParentOrderResponse(
    parentOrder: any,
    productMap?: Map<string, any>,
    voucherMap?: Map<string, any>,
  ): ParentOrderResponseDto {
    const voucher = parentOrder.voucherId
      ? voucherMap?.get(parentOrder.voucherId)
      : undefined;

    const formattedSubOrders = (parentOrder.subOrders ?? []).map((so: any) =>
      this.formatSubOrderResponse(
        { ...so, parentOrder: so.parentOrder || parentOrder },
        productMap,
        voucherMap,
      ),
    );
    const parentImages = formattedSubOrders
      .flatMap((so: any) => so.productImages ?? [])
      .slice(0, 5);

    return {
      id: parentOrder.id,
      userId: parentOrder.userId,
      customerName: parentOrder.customerName,
      customerEmail: parentOrder.customerEmail,
      shippingAddressStreet: parentOrder.shippingAddressStreet,
      shippingAddressCity: parentOrder.shippingAddressCity,
      shippingAddressProvince: parentOrder.shippingAddressProvince,
      shippingAddressPostalCode: parentOrder.shippingAddressPostalCode,
      shippingAddressPhone: parentOrder.shippingAddressPhone,
      subtotal: parentOrder.subtotal,
      totalShippingCost: parentOrder.totalShippingCost,
      totalAdminFee: parentOrder.totalAdminFee,
      discountAmount:
        parentOrder.discountAmount !== undefined &&
        parentOrder.discountAmount !== null
          ? Number(parentOrder.discountAmount)
          : 0,
      voucherId: parentOrder.voucherId || null,
      voucherCode: voucher?.code || parentOrder.voucherCode || null,
      totalAmount: parentOrder.totalAmount,
      status: parentOrder.status,
      paymentStatus: parentOrder.paymentStatus,
      subOrders: formattedSubOrders,
      productImages: parentImages,
      createdAt: parentOrder.createdAt,
      updatedAt: parentOrder.updatedAt,
    };
  }

  private formatSubOrderResponse(
    subOrder: any,
    productMap?: Map<string, any>,
    voucherMap?: Map<string, any>,
  ): SubOrderResponseDto {
    const formattedItems = (subOrder.items ?? []).map((item: any) => {
      const productInfo = productMap?.get(item.productId);
      const img =
        item.productImage ||
        item.imageUrl ||
        productInfo?.imageUrl ||
        productInfo?.images?.[0]?.url ||
        null;
      return {
        id: item.id,
        subOrderId: item.subOrderId,
        productId: item.productId,
        productName: item.productName,
        productImage: img,
        imageUrl: img,
        price: item.price,
        quantity: item.quantity,
        subtotal: item.subtotal,
      };
    });

    const itemImages = formattedItems
      .map((item: any) => item.productImage || item.imageUrl)
      .filter(Boolean);

    const baseTime =
      subOrder.createdAt instanceof Date
        ? subOrder.createdAt
        : new Date(subOrder.createdAt);
    const updateTime =
      subOrder.updatedAt instanceof Date
        ? subOrder.updatedAt
        : new Date(subOrder.updatedAt);

    const logs = [
      {
        status: 'Placed',
        timestamp: baseTime.toISOString(),
        notes: 'Pesanan berhasil dibuat',
      },
    ];

    if (
      ['PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'COMPLETED'].includes(
        subOrder.status,
      )
    ) {
      logs.push({
        status: 'Processed',
        timestamp: new Date(baseTime.getTime() + 10 * 60000).toISOString(),
        notes: 'Pembayaran dikonfirmasi, pesanan diproses penjual',
      });
    }

    if (
      ['PACKED', 'SHIPPED', 'DELIVERED', 'COMPLETED'].includes(subOrder.status)
    ) {
      logs.push({
        status: 'Packed',
        timestamp: new Date(baseTime.getTime() + 30 * 60000).toISOString(),
        notes: 'Pesanan telah dikemas dan siap dikirim',
      });
    }

    if (['SHIPPED', 'DELIVERED', 'COMPLETED'].includes(subOrder.status)) {
      logs.push({
        status: 'Shipped',
        timestamp: new Date(baseTime.getTime() + 60 * 60000).toISOString(),
        notes: `Pesanan dikirim dengan ${subOrder.courierName || 'Kurir'}`,
      });
    }

    if (['DELIVERED', 'COMPLETED'].includes(subOrder.status)) {
      logs.push({
        status: 'Delivered',
        timestamp: updateTime.toISOString(),
        notes: 'Pesanan telah tiba di tujuan',
      });
    }

    if (subOrder.status === 'COMPLETED') {
      logs.push({
        status: 'Completed',
        timestamp: updateTime.toISOString(),
        notes: 'Pesanan telah diterima dan diselesaikan oleh pembeli',
      });
    }

    if (subOrder.cancelRequestedAt && subOrder.status === 'PACKED') {
      const reqTime =
        subOrder.cancelRequestedAt instanceof Date
          ? subOrder.cancelRequestedAt
          : new Date(subOrder.cancelRequestedAt);
      logs.push({
        status: 'CancelRequested',
        timestamp: reqTime.toISOString(),
        notes: `Permintaan pembatalan diajukan pembeli (${subOrder.cancelReason || 'Dibatalkan oleh pembeli'}${subOrder.cancelNote ? ` - ${subOrder.cancelNote}` : ''}) — Menunggu persetujuan penjual maks. 24 jam`,
      });
    }

    if (subOrder.status === 'CANCELLED') {
      const actorLabel =
        subOrder.cancelledBy === 'SELLER'
          ? 'penjual'
          : subOrder.cancelledBy === 'ADMIN'
          ? 'admin platform'
          : subOrder.cancelledBy === 'SYSTEM'
          ? 'sistem otomatis'
          : 'pembeli';
      const reasonDetail = subOrder.cancelReason
        ? ` (${subOrder.cancelReason}${subOrder.cancelNote ? ` - ${subOrder.cancelNote}` : ''})`
        : '';
      const cancelTime = subOrder.cancelledAt
        ? (subOrder.cancelledAt instanceof Date ? subOrder.cancelledAt : new Date(subOrder.cancelledAt)).toISOString()
        : updateTime.toISOString();

      logs.push({
        status: 'Cancelled',
        timestamp: cancelTime,
        notes: `Pesanan dibatalkan oleh ${actorLabel}${reasonDetail}`,
      });
    }

    if (subOrder.dispute) {
      const d = subOrder.dispute;
      if (
        [
          'RETURN_REQUESTED',
          'RETURN_APPROVED',
          'RETURN_SHIPPED',
          'DISPUTE_IN_MEDIATION',
          'RETURNED',
        ].includes(subOrder.status)
      ) {
        logs.push({
          status: 'ReturnRequested',
          timestamp: d.createdAt
            ? (d.createdAt instanceof Date ? d.createdAt : new Date(d.createdAt)).toISOString()
            : updateTime.toISOString(),
          notes: `Komplain diajukan pembeli: ${d.reasonDescription || 'Barang tidak sesuai / rusak'} (${d.solutionType === 'RETURN_AND_REFUND' ? 'Kembalikan Barang & Dana' : 'Pengembalian Dana Saja'})`,
        });
      }
      if (
        ['RETURN_APPROVED', 'RETURN_SHIPPED', 'RETURNED'].includes(subOrder.status) ||
        d.status === 'SELLER_APPROVED'
      ) {
        logs.push({
          status: 'ReturnApproved',
          timestamp: updateTime.toISOString(),
          notes: 'Penjual menyetujui komplain retur. Pembeli diminta mengirimkan paket fisik ke alamat penjual.',
        });
      }
      if (
        ['RETURN_SHIPPED', 'RETURNED'].includes(subOrder.status) ||
        d.status === 'BUYER_SHIPPED_BACK'
      ) {
        logs.push({
          status: 'ReturnShipped',
          timestamp: d.returnShippedAt
            ? (d.returnShippedAt instanceof Date ? d.returnShippedAt : new Date(d.returnShippedAt)).toISOString()
            : updateTime.toISOString(),
          notes: `Paket retur dikirim via ${d.returnCourierName || 'Kurir'} (Resi: ${d.returnTrackingNumber || '-'})`,
        });
      }
      if (
        subOrder.status === 'DISPUTE_IN_MEDIATION' ||
        d.status === 'ADMIN_MEDIATION'
      ) {
        logs.push({
          status: 'DisputeMediation',
          timestamp: updateTime.toISOString(),
          notes: `Penjual menolak komplain: ${d.sellerRejectReason || 'Memerlukan investigasi'}. Mediasi dialihkan ke Tim Arbitrase Admin Larisin.`,
        });
      }
      if (subOrder.status === 'RETURNED' || d.status === 'RESOLVED_REFUNDED') {
        logs.push({
          status: 'Returned',
          timestamp: updateTime.toISOString(),
          notes: 'Komplain selesai. Pengembalian dana telah berhasil diproses.',
        });
      }
    }

    const parent = subOrder.parentOrder;
    const parentVoucherId = parent?.voucherId || subOrder.voucherId;
    const voucher = parentVoucherId
      ? voucherMap?.get(parentVoucherId)
      : undefined;

    const shippingAddress = parent
      ? {
          recipientName: parent.customerName || 'Pelanggan',
          phoneNumber: parent.shippingAddressPhone || '',
          fullAddress: parent.shippingAddressStreet || '',
          city: parent.shippingAddressCity || '',
          province: parent.shippingAddressProvince || '',
          postalCode: parent.shippingAddressPostalCode || '',
        }
      : undefined;

    const subtotalDec = new Decimal(subOrder.subtotal?.toString() || '0');
    const shippingDec = new Decimal(subOrder.shippingCost?.toString() || '0');
    const adminFeeDec = new Decimal(subOrder.adminFeeAmount?.toString() || '0');

    // Calculate allocated discount & subsidy
    let allocatedDiscount = 0;
    if (
      subOrder.discountAmount !== undefined &&
      subOrder.discountAmount !== null
    ) {
      allocatedDiscount = Number(subOrder.discountAmount);
    } else if (parent?.discountAmount) {
      const parentDiscount = Number(parent.discountAmount);
      const parentSubtotal = Number(parent.subtotal || 0);
      if (parentSubtotal > 0) {
        allocatedDiscount = Math.round(
          (subtotalDec.toNumber() / parentSubtotal) * parentDiscount,
        );
      } else {
        allocatedDiscount = parentDiscount;
      }
    }

    // Platform subsidy: 100% of platform voucher discount is funded by platform (not deducted from vendor)
    const platformSubsidy = allocatedDiscount;
    const buyerPaidAmount = Math.max(
      0,
      subtotalDec.plus(shippingDec).minus(allocatedDiscount).toNumber(),
    );
    const netPayoutAmount = subtotalDec
      .plus(shippingDec)
      .minus(adminFeeDec)
      .toNumber();

    const parentOrderSummary = parent
      ? {
          id: parent.id,
          subtotal: Number(parent.subtotal || 0),
          totalShippingCost: Number(parent.totalShippingCost || 0),
          totalAdminFee: Number(parent.totalAdminFee || 0),
          discountAmount: Number(parent.discountAmount || 0),
          voucherId: parent.voucherId || null,
          voucherCode: voucher?.code || parent.voucherCode || null,
          totalAmount: Number(parent.totalAmount || 0),
        }
      : undefined;

    const isPaidEver =
      subOrder.paymentStatus === 'PAID' ||
      subOrder.paymentStatus === 'REFUNDED' ||
      parent?.paymentStatus === 'PAID' ||
      parent?.paymentStatus === 'REFUNDED';
    const isCancelled = subOrder.status === 'CANCELLED';
    const isRefundable = isCancelled && isPaidEver;

    const cancellationInfo =
      isCancelled || subOrder.cancelRequestedAt
        ? {
            reasonCode: subOrder.cancelReasonCode || null,
            reason:
              subOrder.cancelReason ||
              (isCancelled ? 'Dibatalkan oleh pembeli' : 'Permintaan pembatalan'),
            note: subOrder.cancelNote || null,
            cancelledBy: (subOrder.cancelledBy || (isCancelled ? 'BUYER' : null)) as any,
            cancelledAt: subOrder.cancelledAt
              ? new Date(subOrder.cancelledAt).toISOString()
              : isCancelled
              ? updateTime.toISOString()
              : null,
            cancelRequestedAt: subOrder.cancelRequestedAt
              ? new Date(subOrder.cancelRequestedAt).toISOString()
              : null,
            isCancelPendingSellerApproval: Boolean(
              subOrder.cancelRequestedAt && subOrder.status === 'PACKED',
            ),
          }
        : undefined;

    const refundInfo = isCancelled
      ? {
          isRefundable,
          refundAmount: isRefundable ? buyerPaidAmount : 0,
          paymentMethod: (parent as any)?.paymentMethod || 'Metode Pembayaran Awal',
          bankCode: null,
          refundStatus: (isRefundable ? 'PROCESSED' : 'NONE') as 'NONE' | 'PENDING' | 'PROCESSED' | 'FAILED',
          destinationLabel: isRefundable
            ? 'Metode Pembayaran Awal'
            : 'Tidak Ada Pengembalian (Belum Bayar)',
          estimatedSla: isRefundable ? 'Instan s.d. 1x24 jam kerja' : '-',
          transactionId: isRefundable ? `ref-${subOrder.id}` : null,
          processedAt: isRefundable
            ? subOrder.cancelledAt
              ? new Date(subOrder.cancelledAt).toISOString()
              : updateTime.toISOString()
            : null,
          breakdown: {
            subtotal: subtotalDec.toNumber(),
            shippingCost: shippingDec.toNumber(),
            discountAmount: allocatedDiscount,
            voucherCode: voucher?.code || parent?.voucherCode || null,
            courierName: subOrder.courierName || null,
            buyerPaidAmount,
          },
        }
      : undefined;

    const nowTime = Date.now();
    const updateTimeMs = updateTime.getTime();
    const isWithinGuarantee =
      subOrder.status === 'COMPLETED'
        ? nowTime - updateTimeMs <= 7 * 24 * 60 * 60 * 1000 // Garansi 7 hari
        : subOrder.status === 'DELIVERED';
    const isDisputable =
      (subOrder.status === 'DELIVERED' ||
        (subOrder.status === 'COMPLETED' && isWithinGuarantee)) &&
      ![
        'CANCELLED',
        'RETURNED',
        'RETURN_REQUESTED',
        'RETURN_APPROVED',
        'RETURN_SHIPPED',
        'DISPUTE_IN_MEDIATION',
      ].includes(subOrder.status);

    const disputeData = subOrder.dispute
      ? {
          id: subOrder.dispute.id,
          subOrderId: subOrder.dispute.subOrderId,
          solutionType: subOrder.dispute.solutionType,
          reasonCode: subOrder.dispute.reasonCode,
          reasonDescription: subOrder.dispute.reasonDescription,
          buyerNote: subOrder.dispute.buyerNote,
          refundAmount: Number(subOrder.dispute.refundAmount || 0),
          evidenceImageUrls: subOrder.dispute.evidenceImageUrls || [],
          evidenceVideoUrl: subOrder.dispute.evidenceVideoUrl || null,
          status: subOrder.dispute.status,
          sellerResponseDeadline: subOrder.dispute.sellerResponseDeadline
            ? new Date(subOrder.dispute.sellerResponseDeadline).toISOString()
            : null,
          sellerRejectReason: subOrder.dispute.sellerRejectReason,
          sellerCounterProofUrls: subOrder.dispute.sellerCounterProofUrls || [],
          returnCourierName: subOrder.dispute.returnCourierName,
          returnTrackingNumber: subOrder.dispute.returnTrackingNumber,
          returnShippedAt: subOrder.dispute.returnShippedAt
            ? new Date(subOrder.dispute.returnShippedAt).toISOString()
            : null,
          returnReceivedAt: subOrder.dispute.returnReceivedAt
            ? new Date(subOrder.dispute.returnReceivedAt).toISOString()
            : null,
          adminNotes: subOrder.dispute.adminNotes,
          arbitratedBy: subOrder.dispute.arbitratedBy,
          arbitratedAt: subOrder.dispute.arbitratedAt
            ? new Date(subOrder.dispute.arbitratedAt).toISOString()
            : null,
          createdAt: subOrder.dispute.createdAt
            ? new Date(subOrder.dispute.createdAt).toISOString()
            : null,
        }
      : null;

    return {
      id: subOrder.id,
      parentOrderId: subOrder.parentOrderId,
      shopId: subOrder.shopId,
      shopName: subOrder.shopName,
      userId: subOrder.userId,
      customerName: parent?.customerName || undefined,
      customerEmail: parent?.customerEmail || undefined,
      customerPhone: parent?.shippingAddressPhone || undefined,
      shippingAddress,
      subtotal: subOrder.subtotal,
      shippingCost: subOrder.shippingCost,
      adminFeePercent:
        subOrder.adminFeePercent !== undefined &&
        subOrder.adminFeePercent !== null
          ? Number(subOrder.adminFeePercent)
          : 2,
      adminFeeAmount: subOrder.adminFeeAmount,
      totalAmount: subOrder.totalAmount,
      netPayoutAmount,
      discountAmount: allocatedDiscount,
      voucherId: parentVoucherId || null,
      voucherCode: voucher?.code || parent?.voucherCode || null,
      voucherDescription: voucher?.description || voucher?.title || null,
      platformSubsidy,
      buyerPaidAmount,
      parentOrderSummary,
      courierName: subOrder.courierName,
      trackingNumber: subOrder.trackingNumber,
      shippingEstimate: subOrder.shippingEstimate,
      status: subOrder.status,
      paymentStatus: subOrder.paymentStatus,
      items: formattedItems,
      productImages: itemImages,
      statusLogs: logs,
      cancellationInfo,
      refundInfo,
      dispute: disputeData,
      isDisputable,
      createdAt: subOrder.createdAt,
      updatedAt: subOrder.updatedAt,
    };
  }

  async getActiveVouchers(queryOrIncludeAll: VoucherQueryDto | boolean = false) {
    const now = new Date();
    const isDto = typeof queryOrIncludeAll === 'object' && queryOrIncludeAll !== null;
    const includeAll = isDto
      ? Boolean(queryOrIncludeAll.includeAll ?? queryOrIncludeAll.all ?? false)
      : Boolean(queryOrIncludeAll);

    const page = isDto ? Math.max(1, Number(queryOrIncludeAll.page) || 1) : 1;
    const limit = isDto ? Math.max(1, Math.min(100, Number(queryOrIncludeAll.limit) || 20)) : 20;
    const search = isDto && queryOrIncludeAll.search ? queryOrIncludeAll.search.trim() : undefined;
    const status = isDto ? queryOrIncludeAll.status : undefined;
    const sortBy = isDto && queryOrIncludeAll.sortBy ? queryOrIncludeAll.sortBy : (includeAll ? 'createdAt' : 'expiresAt');
    const sortOrder = isDto && queryOrIncludeAll.sortOrder ? (queryOrIncludeAll.sortOrder.toLowerCase() === 'asc' ? 'asc' : 'desc') : (includeAll ? 'desc' : 'asc');

    try {
      const whereClause: any = {};

      if (status) {
        if (status === 'active') {
          whereClause.isActive = true;
          whereClause.startsAt = { lte: now };
          whereClause.expiresAt = { gt: now };
        } else if (status === 'expired') {
          whereClause.expiresAt = { lte: now };
        } else if (status === 'upcoming') {
          whereClause.startsAt = { gt: now };
        } else if (status === 'inactive') {
          whereClause.isActive = false;
        }
        // status === 'all' -> no extra date/active filter
      } else if (!includeAll) {
        whereClause.isActive = true;
        whereClause.startsAt = { lte: now };
        whereClause.expiresAt = { gt: now };
      }

      if (search) {
        whereClause.OR = [
          { code: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ];
      }

      const total = await this.prisma.voucher.count({ where: whereClause });

      const allowedSortFields = ['createdAt', 'expiresAt', 'startsAt', 'code', 'discountAmount', 'minPurchase', 'quota'];
      const sortField = allowedSortFields.includes(sortBy) ? sortBy : (includeAll ? 'createdAt' : 'expiresAt');

      const vouchers = await this.prisma.voucher.findMany({
        where: whereClause,
        include: {
          _count: {
            select: { claimedBy: true },
          },
        },
        orderBy: { [sortField]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      });

      if (vouchers && vouchers.length > 0) {
        const mapped = vouchers.map((v) => ({
          ...v,
          discountAmount: Number(v.discountAmount),
          minPurchase: Number(v.minPurchase),
          claimedCount: v._count?.claimedBy ?? 0,
          startsAt: v.startsAt ?? v.createdAt,
        }));

        return {
          data: mapped,
          meta: createPaginationMeta(total, page, limit),
        };
      }

      // Return in-memory vouchers if DB returns empty
      let filtered = this.inMemoryVouchers.filter((v) => {
        if (status) {
          if (status === 'active') {
            return v.isActive && new Date(v.startsAt || v.createdAt) <= now && new Date(v.expiresAt) > now;
          } else if (status === 'expired') {
            return new Date(v.expiresAt) <= now;
          } else if (status === 'upcoming') {
            return new Date(v.startsAt || v.createdAt) > now;
          } else if (status === 'inactive') {
            return !v.isActive;
          }
          return true;
        }
        if (includeAll) return true;
        return v.isActive && new Date(v.startsAt || v.createdAt) <= now && new Date(v.expiresAt) > now;
      });

      if (search) {
        const s = search.toLowerCase();
        filtered = filtered.filter(
          (v) => (v.code && v.code.toLowerCase().includes(s)) || (v.description && v.description.toLowerCase().includes(s)),
        );
      }

      filtered.sort((a, b) => {
        let valA = a[sortBy] ?? a.createdAt;
        let valB = b[sortBy] ?? b.createdAt;
        if (valA instanceof Date) valA = valA.getTime();
        if (valB instanceof Date) valB = valB.getTime();
        if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });

      const fallbackTotal = filtered.length;
      const paginated = filtered.slice((page - 1) * limit, page * limit);

      const mapped = paginated.map((v) => ({
        ...v,
        discountAmount: Number(v.discountAmount),
        minPurchase: Number(v.minPurchase),
        claimedCount: v.claimedCount ?? 0,
        startsAt: v.startsAt ?? v.createdAt,
      }));

      return {
        data: mapped,
        meta: createPaginationMeta(fallbackTotal, page, limit),
      };
    } catch (err: any) {
      this.logger.warn(
        `[Voucher] Database query failed: ${err?.message || err}. Returning fallback vouchers.`,
      );
      let filtered = this.inMemoryVouchers.filter((v) => {
        if (status) {
          if (status === 'active') {
            return v.isActive && new Date(v.startsAt || v.createdAt) <= now && new Date(v.expiresAt) > now;
          } else if (status === 'expired') {
            return new Date(v.expiresAt) <= now;
          } else if (status === 'upcoming') {
            return new Date(v.startsAt || v.createdAt) > now;
          } else if (status === 'inactive') {
            return !v.isActive;
          }
          return true;
        }
        if (includeAll) return true;
        return v.isActive && new Date(v.startsAt || v.createdAt) <= now && new Date(v.expiresAt) > now;
      });

      if (search) {
        const s = search.toLowerCase();
        filtered = filtered.filter(
          (v) => (v.code && v.code.toLowerCase().includes(s)) || (v.description && v.description.toLowerCase().includes(s)),
        );
      }

      filtered.sort((a, b) => {
        let valA = a[sortBy] ?? a.createdAt;
        let valB = b[sortBy] ?? b.createdAt;
        if (valA instanceof Date) valA = valA.getTime();
        if (valB instanceof Date) valB = valB.getTime();
        if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });

      const fallbackTotal = filtered.length;
      const paginated = filtered.slice((page - 1) * limit, page * limit);

      const mapped = paginated.map((v) => ({
        ...v,
        discountAmount: Number(v.discountAmount),
        minPurchase: Number(v.minPurchase),
        claimedCount: v.claimedCount ?? 0,
        startsAt: v.startsAt ?? v.createdAt,
      }));

      return {
        data: mapped,
        meta: createPaginationMeta(fallbackTotal, page, limit),
      };
    }
  }

  async getVoucherById(id: string) {
    const voucher = await this.prisma.voucher.findUnique({
      where: { id },
      include: {
        _count: {
          select: { claimedBy: true },
        },
      },
    });

    if (voucher) {
      return {
        ...voucher,
        discountAmount: Number(voucher.discountAmount),
        minPurchase: Number(voucher.minPurchase),
        claimedCount: voucher._count?.claimedBy ?? 0,
        startsAt: voucher.startsAt ?? voucher.createdAt,
      };
    }

    const inMem = this.inMemoryVouchers.find((v) => v.id === id);
    if (!inMem) {
      throw new NotFoundException(`Voucher dengan ID "${id}" tidak ditemukan`);
    }

    return {
      ...inMem,
      discountAmount: Number(inMem.discountAmount),
      minPurchase: Number(inMem.minPurchase),
      claimedCount: inMem.claimedCount ?? 0,
      startsAt: inMem.startsAt ?? inMem.createdAt,
    };
  }

  async createVoucher(data: any) {
    if (!data.code || !data.discountAmount) {
      throw new BadRequestException('Kode voucher dan nominal diskon wajib diisi');
    }

    const code = data.code.trim().toUpperCase();
    const startsAt = data.startsAt ? new Date(data.startsAt) : new Date();
    const expiresAt = data.expiresAt
      ? new Date(data.expiresAt)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    if (isNaN(startsAt.getTime())) {
      throw new BadRequestException('Format tanggal dan jam mulai aktif (startsAt) tidak valid');
    }
    if (isNaN(expiresAt.getTime())) {
      throw new BadRequestException('Format tanggal dan jam kedaluwarsa (expiresAt) tidak valid');
    }
    if (expiresAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException(
        'Batas akhir masa berlaku voucher (tanggal & jam) harus lebih besar dari tanggal & jam mulai aktif',
      );
    }

    try {
      const existing = await this.prisma.voucher.findUnique({ where: { code } });
      if (existing) {
        throw new BadRequestException(`Kode voucher "${code}" sudah digunakan. Gunakan kode lain.`);
      }

      const created = await this.prisma.voucher.create({
        data: {
          code,
          description: data.description || `Diskon Voucher ${code}`,
          discountAmount: new Decimal(data.discountAmount),
          minPurchase: new Decimal(data.minPurchase || 0),
          quota: Number(data.quota || 100),
          isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
          startsAt,
          expiresAt,
        },
      });

      return {
        ...created,
        discountAmount: Number(created.discountAmount),
        minPurchase: Number(created.minPurchase),
        claimedCount: 0,
        startsAt: created.startsAt,
      };
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(`[Voucher] Database write failed (${err?.message || err}). Storing in-memory.`);

      const duplicate = this.inMemoryVouchers.find((v) => v.code === code);
      if (duplicate) {
        throw new BadRequestException(`Kode voucher "${code}" sudah digunakan. Gunakan kode lain.`);
      }

      const newVoucher = {
        id: `voucher-${Date.now()}`,
        code,
        description: data.description || `Diskon Voucher ${code}`,
        discountAmount: new Decimal(data.discountAmount),
        minPurchase: new Decimal(data.minPurchase || 0),
        quota: Number(data.quota || 100),
        claimedCount: 0,
        isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
        startsAt,
        expiresAt,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      this.inMemoryVouchers.unshift(newVoucher);
      return {
        ...newVoucher,
        discountAmount: Number(newVoucher.discountAmount),
        minPurchase: Number(newVoucher.minPurchase),
        startsAt: newVoucher.startsAt,
      };
    }
  }

  async updateVoucher(id: string, data: any) {
    try {
      const existing = await this.prisma.voucher.findUnique({ where: { id } });
      if (!existing) {
        throw new Error('Not found in DB');
      }

      const updateData: any = {};
      if (data.code !== undefined && data.code.trim() !== '') {
        const newCode = data.code.trim().toUpperCase();
        if (newCode !== existing.code) {
          const duplicate = await this.prisma.voucher.findUnique({ where: { code: newCode } });
          if (duplicate) {
            throw new BadRequestException(`Kode voucher "${newCode}" sudah digunakan.`);
          }
          updateData.code = newCode;
        }
      }
      if (data.description !== undefined) updateData.description = data.description;
      if (data.discountAmount !== undefined) updateData.discountAmount = new Decimal(data.discountAmount);
      if (data.minPurchase !== undefined) updateData.minPurchase = new Decimal(data.minPurchase);
      if (data.quota !== undefined) updateData.quota = Number(data.quota);
      if (data.isActive !== undefined) updateData.isActive = Boolean(data.isActive);

      let effectiveStartsAt = (existing.startsAt || existing.createdAt) as Date;
      let effectiveExpiresAt = existing.expiresAt as Date;

      if (data.startsAt !== undefined) {
        const parsedStart = new Date(data.startsAt);
        if (isNaN(parsedStart.getTime())) {
          throw new BadRequestException('Format tanggal dan jam mulai aktif (startsAt) tidak valid');
        }
        effectiveStartsAt = parsedStart;
        updateData.startsAt = parsedStart;
      }

      if (data.expiresAt !== undefined) {
        const parsedExpires = new Date(data.expiresAt);
        if (isNaN(parsedExpires.getTime())) {
          throw new BadRequestException('Format tanggal dan jam kedaluwarsa (expiresAt) tidak valid');
        }
        effectiveExpiresAt = parsedExpires;
        updateData.expiresAt = parsedExpires;
      }

      if (effectiveExpiresAt.getTime() <= effectiveStartsAt.getTime()) {
        throw new BadRequestException(
          'Batas akhir masa berlaku voucher (tanggal & jam) harus lebih besar dari tanggal & jam mulai aktif',
        );
      }

      const updated = await this.prisma.voucher.update({
        where: { id },
        data: updateData,
        include: {
          _count: {
            select: { claimedBy: true },
          },
        },
      });

      return {
        ...updated,
        discountAmount: Number(updated.discountAmount),
        minPurchase: Number(updated.minPurchase),
        claimedCount: updated._count?.claimedBy ?? 0,
        startsAt: updated.startsAt ?? updated.createdAt,
      };
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(`[Voucher] DB update failed (${err?.message || err}). Updating in-memory.`);

      const index = this.inMemoryVouchers.findIndex((v) => v.id === id);
      if (index === -1) {
        throw new NotFoundException(`Voucher dengan ID "${id}" tidak ditemukan`);
      }

      const current = this.inMemoryVouchers[index];
      if (data.code !== undefined && data.code.trim() !== '') {
        const newCode = data.code.trim().toUpperCase();
        if (newCode !== current.code) {
          const dup = this.inMemoryVouchers.find((v) => v.code === newCode && v.id !== id);
          if (dup) {
            throw new BadRequestException(`Kode voucher "${newCode}" sudah digunakan.`);
          }
          current.code = newCode;
        }
      }
      if (data.description !== undefined) current.description = data.description;
      if (data.discountAmount !== undefined) current.discountAmount = new Decimal(data.discountAmount);
      if (data.minPurchase !== undefined) current.minPurchase = new Decimal(data.minPurchase);
      if (data.quota !== undefined) current.quota = Number(data.quota);
      if (data.isActive !== undefined) current.isActive = Boolean(data.isActive);

      let effectiveStartsAt = (current.startsAt || current.createdAt) as Date;
      let effectiveExpiresAt = current.expiresAt as Date;

      if (data.startsAt !== undefined) {
        const parsedStart = new Date(data.startsAt);
        if (isNaN(parsedStart.getTime())) {
          throw new BadRequestException('Format tanggal dan jam mulai aktif (startsAt) tidak valid');
        }
        effectiveStartsAt = parsedStart;
        current.startsAt = parsedStart;
      }

      if (data.expiresAt !== undefined) {
        const parsedExpires = new Date(data.expiresAt);
        if (isNaN(parsedExpires.getTime())) {
          throw new BadRequestException('Format tanggal dan jam kedaluwarsa (expiresAt) tidak valid');
        }
        effectiveExpiresAt = parsedExpires;
        current.expiresAt = parsedExpires;
      }

      if (effectiveExpiresAt.getTime() <= effectiveStartsAt.getTime()) {
        throw new BadRequestException(
          'Batas akhir masa berlaku voucher (tanggal & jam) harus lebih besar dari tanggal & jam mulai aktif',
        );
      }

      current.updatedAt = new Date();

      return {
        ...current,
        discountAmount: Number(current.discountAmount),
        minPurchase: Number(current.minPurchase),
        startsAt: current.startsAt ?? current.createdAt,
      };
    }
  }

  async deleteVoucher(id: string) {
    try {
      const existing = await this.prisma.voucher.findUnique({ where: { id } });
      if (!existing) {
        throw new Error('Not found in DB');
      }

      const deleted = await this.prisma.voucher.delete({
        where: { id },
      });

      return {
        ...deleted,
        discountAmount: Number(deleted.discountAmount),
        minPurchase: Number(deleted.minPurchase),
      };
    } catch (err: any) {
      this.logger.warn(`[Voucher] DB delete failed (${err?.message || err}). Deleting in-memory.`);
      const index = this.inMemoryVouchers.findIndex((v) => v.id === id);
      if (index === -1) {
        throw new NotFoundException(`Voucher dengan ID "${id}" tidak ditemukan`);
      }
      const deleted = this.inMemoryVouchers.splice(index, 1)[0];
      return deleted;
    }
  }

  async getUserClaimedVouchers(userId: string, includeUsed = false) {
    if (!userId) return [];
    try {
      const whereCondition: any = {
        userId,
        voucher: {
          isActive: true,
        },
      };
      if (!includeUsed) {
        whereCondition.isUsed = false;
        whereCondition.voucher.startsAt = { lte: new Date() };
        whereCondition.voucher.expiresAt = { gt: new Date() };
      }

      const userVouchers = await this.prisma.userVoucher.findMany({
        where: whereCondition,
        include: {
          voucher: true,
        },
        orderBy: {
          createdAt: 'desc',
        },
      });

      if (userVouchers && userVouchers.length > 0) {
        return userVouchers.map((uv) => ({
          ...uv.voucher,
          discountAmount: Number(uv.voucher.discountAmount),
          minPurchase: Number(uv.voucher.minPurchase),
          claimedAt: uv.createdAt,
          userVoucherId: uv.id,
          isUsed: uv.isUsed,
        }));
      }

      // If DB has no claims, check in-memory claims
      const inMemoryClaims = this.inMemoryUserVouchers.filter(
        (uv) => uv.userId === userId && (includeUsed || !uv.isUsed),
      );
      return inMemoryClaims
        .map((uv) => {
          const voucher = this.inMemoryVouchers.find((v) => v.id === uv.voucherId);
          if (!voucher) return null;
          return {
            ...voucher,
            discountAmount: Number(voucher.discountAmount),
            minPurchase: Number(voucher.minPurchase),
            claimedAt: uv.createdAt,
            userVoucherId: uv.id,
            isUsed: uv.isUsed,
          };
        })
        .filter(
          (v): v is NonNullable<typeof v> =>
            !!v &&
            v.isActive &&
            (includeUsed ||
              ((!v.startsAt || new Date(v.startsAt) <= new Date()) &&
                new Date(v.expiresAt) > new Date())),
        );
    } catch (err: any) {
      this.logger.warn(`[User Voucher] Query failed: ${err?.message || err}. Checking in-memory.`);
      const inMemoryClaims = this.inMemoryUserVouchers.filter(
        (uv) => uv.userId === userId && (includeUsed || !uv.isUsed),
      );
      return inMemoryClaims
        .map((uv) => {
          const voucher = this.inMemoryVouchers.find((v) => v.id === uv.voucherId);
          if (!voucher) return null;
          return {
            ...voucher,
            discountAmount: Number(voucher.discountAmount),
            minPurchase: Number(voucher.minPurchase),
            claimedAt: uv.createdAt,
            userVoucherId: uv.id,
            isUsed: uv.isUsed,
          };
        })
        .filter(
          (v): v is NonNullable<typeof v> =>
            !!v &&
            v.isActive &&
            (includeUsed ||
              ((!v.startsAt || new Date(v.startsAt) <= new Date()) &&
                new Date(v.expiresAt) > new Date())),
        );
    }
  }

  async claimVoucher(userId: string, voucherId: string) {
    if (!userId) {
      throw new BadRequestException('Pengguna harus login untuk mengklaim voucher');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const voucher = await tx.voucher.findUnique({
          where: { id: voucherId },
        });

        if (!voucher) {
          throw new NotFoundException('Voucher tidak ditemukan');
        }

        const now = new Date();
        if (!voucher.isActive) {
          throw new BadRequestException('Voucher sedang dinonaktifkan oleh platform');
        }

        if (voucher.startsAt && voucher.startsAt > now) {
          const startStr = new Date(voucher.startsAt).toLocaleString('id-ID', {
            timeZone: 'Asia/Jakarta',
            dateStyle: 'medium',
            timeStyle: 'short',
          });
          throw new BadRequestException(
            `Voucher ${voucher.code} belum dapat diklaim. Periode klaim dimulai pada ${startStr} WIB`,
          );
        }

        if (voucher.expiresAt <= now) {
          throw new BadRequestException(
            'Voucher sudah tidak aktif atau kadaluarsa',
          );
        }

        // Cek apakah user sudah pernah mengklaim voucher ini
        const existingClaim = await tx.userVoucher.findUnique({
          where: {
            userId_voucherId: {
              userId,
              voucherId,
            },
          },
        });

        if (existingClaim) {
          if (existingClaim.isUsed) {
            throw new BadRequestException(
              `Voucher ${voucher.code} sudah pernah Anda gunakan pada transaksi sebelumnya. Kuota voucher ini dibatasi 1x pemakaian per akun.`,
            );
          }
          throw new BadRequestException(
            `Voucher ${voucher.code} sudah tersimpan di akun Anda dan siap digunakan saat checkout.`,
          );
        }

        // Cek kuota secara atomik dalam transaksi
        const claimCount = await tx.userVoucher.count({
          where: { voucherId },
        });

        if (claimCount >= voucher.quota) {
          throw new BadRequestException('Kuota klaim voucher ini sudah habis');
        }

        await tx.userVoucher.create({
          data: {
            userId,
            voucherId,
          },
        });

        return {
          message: `Voucher ${voucher.code} berhasil diklaim. Gunakan saat checkout!`,
          voucherId: voucher.id,
          discountAmount: Number(voucher.discountAmount),
        };
      });
    } catch (err: any) {
      if (err instanceof BadRequestException || err instanceof NotFoundException) {
        throw err;
      }
      this.logger.warn(`[Voucher Claim] DB transaction failed (${err?.message || err}). Claiming in-memory.`);

      const voucher = this.inMemoryVouchers.find((v) => v.id === voucherId);
      if (!voucher) {
        throw new NotFoundException('Voucher tidak ditemukan');
      }
      const now = new Date();
      if (!voucher.isActive) {
        throw new BadRequestException('Voucher sedang dinonaktifkan oleh platform');
      }
      if (voucher.startsAt && new Date(voucher.startsAt) > now) {
        const startStr = new Date(voucher.startsAt).toLocaleString('id-ID', {
          timeZone: 'Asia/Jakarta',
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        throw new BadRequestException(
          `Voucher ${voucher.code} belum dapat diklaim. Periode klaim dimulai pada ${startStr} WIB`,
        );
      }
      if (new Date(voucher.expiresAt) <= now) {
        throw new BadRequestException('Voucher sudah tidak aktif atau kadaluarsa');
      }

      const existingClaim = this.inMemoryUserVouchers.find(
        (uv) => uv.userId === userId && uv.voucherId === voucherId,
      );
      if (existingClaim) {
        if (existingClaim.isUsed) {
          throw new BadRequestException(
            `Voucher ${voucher.code} sudah pernah Anda gunakan pada transaksi sebelumnya. Kuota voucher ini dibatasi 1x pemakaian per akun.`,
          );
        }
        throw new BadRequestException(
          `Voucher ${voucher.code} sudah tersimpan di akun Anda dan siap digunakan saat checkout.`,
        );
      }

      const totalClaims = this.inMemoryUserVouchers.filter((uv) => uv.voucherId === voucherId).length;
      if (totalClaims >= voucher.quota) {
        throw new BadRequestException('Kuota klaim voucher ini sudah habis');
      }

      this.inMemoryUserVouchers.push({
        id: `uv-${Date.now()}`,
        userId,
        voucherId,
        isUsed: false,
        createdAt: new Date(),
      });
      voucher.claimedCount = (voucher.claimedCount || 0) + 1;

      return {
        message: `Voucher ${voucher.code} berhasil diklaim. Gunakan saat checkout!`,
        voucherId: voucher.id,
        discountAmount: Number(voucher.discountAmount),
      };
    }
  }

  /**
   * [Zero-Trust Security] Endpoint evaluasi kelayakan voucher untuk Cart & Checkout.
   * Mengembalikan status kelayakan, diskon terhitung, dan pesan penjelasan detail.
   */
  async validateVoucherForCart(body: {
    voucherId: string;
    items?: Array<{
      productId: string;
      price: number;
      quantity: number;
      productName?: string;
    }>;
    subtotal?: number;
    userId?: string;
  }) {
    if (!body.voucherId) {
      throw new BadRequestException('voucherId wajib diisi');
    }

    let voucher: any = null;
    if (body.userId) {
      const existingUserVoucher = await this.prisma.userVoucher.findFirst({
        where: {
          voucherId: body.voucherId,
          userId: body.userId,
        },
        include: { voucher: true },
      });

      if (existingUserVoucher) {
        if (existingUserVoucher.isUsed) {
          return {
            isEligible: false,
            discountAmount: 0,
            categoryDisplayName: 'Semua Produk',
            qualifyingSubtotal: 0,
            shortfallAmount: 0,
            isUsed: true,
            message:
              'Voucher promo ini sudah pernah Anda gunakan pada transaksi sebelumnya.',
          };
        }
        voucher = existingUserVoucher.voucher;
      }
    }

    if (!voucher && body.userId) {
      const inMemClaim = this.inMemoryUserVouchers.find(
        (uv) => uv.voucherId === body.voucherId && uv.userId === body.userId,
      );
      if (inMemClaim) {
        if (inMemClaim.isUsed) {
          return {
            isEligible: false,
            discountAmount: 0,
            categoryDisplayName: 'Semua Produk',
            qualifyingSubtotal: 0,
            shortfallAmount: 0,
            isUsed: true,
            message:
              'Voucher promo ini sudah pernah Anda gunakan pada transaksi sebelumnya.',
          };
        }
        voucher = this.inMemoryVouchers.find(
          (v) => v.id === inMemClaim.voucherId,
        );
      }
    }

    if (!voucher) {
      voucher = await this.prisma.voucher.findUnique({
        where: { id: body.voucherId },
      });
    }

    if (!voucher) {
      voucher = this.inMemoryVouchers.find((v) => v.id === body.voucherId);
    }

    if (!voucher) {
      return {
        isEligible: false,
        discountAmount: 0,
        categoryDisplayName: 'Semua Produk',
        qualifyingSubtotal: 0,
        shortfallAmount: 0,
        message: 'Voucher tidak ditemukan atau sudah tidak berlaku.',
      };
    }

    const items = body.items || [];
    const productIds = Array.from(
      new Set(items.map((i) => i.productId).filter(Boolean)),
    );
    const productMap =
      productIds.length > 0
        ? await this.productContract.getProductsBatch(productIds)
        : new Map();

    const subtotal =
      body.subtotal !== undefined
        ? new Decimal(body.subtotal)
        : items.reduce(
            (acc, item) =>
              acc.plus(new Decimal(item.price).times(item.quantity)),
            new Decimal(0),
          );

    try {
      const result = this.validateVoucherEligibility(
        voucher,
        items,
        productMap,
        subtotal,
      );
      return {
        isEligible: true,
        discountAmount: Number(result.discountAmount),
        categoryDisplayName: result.categoryDisplayName,
        qualifyingSubtotal: Number(result.qualifyingSubtotal),
        shortfallAmount: 0,
        message: 'Voucher memenuhi syarat dan siap digunakan.',
      };
    } catch (err: any) {
      const categoryRule = this.getVoucherTargetCategory(voucher);
      return {
        isEligible: false,
        discountAmount: 0,
        categoryDisplayName: categoryRule.categoryDisplayName,
        qualifyingSubtotal: 0,
        shortfallAmount: Number(voucher.minPurchase),
        message: err?.message || 'Syarat voucher tidak terpenuhi.',
      };
    }
  }
}
