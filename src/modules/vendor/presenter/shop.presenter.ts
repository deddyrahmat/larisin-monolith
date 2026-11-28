export function toOwnerShopSummary(shop: any) {
  if (!shop) return null;
  return {
    id: shop.id,
    name: shop.name,
    slug: shop.slug,
    logoUrl: shop.logoUrl,
    bannerUrl: shop.bannerUrl,
    category: shop.category,
    city: shop.city || shop.addressCity || null,
    province: shop.province || null,
    address: shop.address || null,
    status: shop.status,
    verificationStatus: shop.verificationStatus,
    rejectionReason: shop.rejectionReason,
    bank: {
      code: shop.bankCode,
      accountName: shop.bankAccountName,
      accountNumberMasked: shop.bankAccountNumber ? `••••${shop.bankAccountNumber.slice(-4)}` : undefined,
    },
    wallet: shop.wallet ? {
      tier: shop.wallet.tier,
      balance: shop.wallet.balance,
    } : undefined,
  };
}

export function toPublicShop(shop: any) {
  if (!shop) return null;
  return {
    id: shop.id,
    name: shop.name,
    slug: shop.slug,
    logoUrl: shop.logoUrl,
    bannerUrl: shop.bannerUrl,
    description: shop.description,
    city: shop.city || shop.addressCity || null,
    province: shop.province || null,
    address: shop.address || null,
    status: shop.status,
    verificationStatus: shop.verificationStatus,
    isVerified: shop.verificationStatus === 'VERIFIED' || shop.status === 'ACTIVE_VERIFIED',
    rating: shop.rating ?? 4.9,
    createdAt: shop.createdAt,
  };
}

