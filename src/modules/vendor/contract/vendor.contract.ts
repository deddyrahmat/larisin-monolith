export const VENDOR_CONTRACT = 'VENDOR_CONTRACT';

export interface ShopWalletSummary {
  id: string;
  balance: number;
  frozenBalance: number;
  totalEarnings: number;
  totalWithdrawn: number;
  withdrawableBalance: number;
}

export interface IVendorContract {
  getShopById(shopId: string): Promise<any | null>;
  getShopDetails(shopId: string): Promise<any | null>;
  getShopsDetailsBatch(shopIds: string[]): Promise<Map<string, any>>;
  searchShops(
    search?: string,
    limit?: number,
  ): Promise<
    Array<{
      id: string;
      name: string;
      slug: string;
      logoUrl?: string | null;
      status: string;
      verificationStatus: string;
    }>
  >;
  countShops(): Promise<number>;
}
