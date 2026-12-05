import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LruTtlCache } from './lru-ttl-cache.js';
import {
  DEFAULT_MAX_CATALOG_PRICE,
  SortOption,
  buildCatalogCacheKey,
  isAuthorizedShopCatalogReader,
  isInvalidPriceRange,
  parseSafePositiveInt,
  resolveCatalogOrderBy,
  resolveMaxCatalogPrice,
  resolveVendorTotalStrategy,
  sanitizeProductDescriptionHtml,
} from './catalog-query.policy.js';

void describe('Catalog Query Pure Domain Policy (SYNC-01 s/d SYNC-06)', () => {
  void describe('SYNC-01 (CAT-04): isAuthorizedShopCatalogReader', () => {
    void it('menolak guest / userContext kosong', () => {
      assert.equal(isAuthorizedShopCatalogReader(undefined, 'shp_1'), false);
      assert.equal(isAuthorizedShopCatalogReader({ id: 'u1' }, undefined), false);
    });

    void it('menolak CUSTOMER tanpa tenant_permissions walaupun targetShopId dikirim', () => {
      assert.equal(
        isAuthorizedShopCatalogReader(
          { id: 'u_cust', role: 'CUSTOMER', tenant_permissions: {} },
          'shp_target',
        ),
        false,
      );
    });

    void it('menolak Platform Admin (Strict Portal Segregation: tenant_permissions kosong)', () => {
      assert.equal(
        isAuthorizedShopCatalogReader(
          { id: 'u_admin', primaryRole: 'SUPER_ADMIN', tenant_permissions: {} },
          'shp_target',
        ),
        false,
      );
    });

    void it('menolak staf Keuangan Toko yang tidak memiliki izin katalog (Least Privilege)', () => {
      assert.equal(
        isAuthorizedShopCatalogReader(
          {
            id: 'u_finance',
            primaryRole: 'VENDOR_STAFF',
            tenant_permissions: {
              shp_1: ['wallet:read', 'withdrawal:create', 'finance:read'],
            },
          },
          'shp_1',
        ),
        false,
      );
    });

    void it('mengizinkan Vendor Owner / Admin Toko / Gudang / CS dengan izin katalog untuk tokonya sendiri', () => {
      const roles = [
        ['product:read', 'product:create', 'product:update', 'product:delete', 'promotion:manage'],
        ['product:read', 'product:update'],
        ['product:read'],
        ['shop:manage'],
      ];

      for (const perms of roles) {
        assert.equal(
          isAuthorizedShopCatalogReader(
            {
              id: 'u_vendor',
              primaryRole: 'VENDOR_STAFF',
              tenant_permissions: { shp_1: perms },
            },
            'shp_1',
          ),
          true,
        );
      }
    });

    void it('menolak vendor mengakses draft toko lain (isolasi lintas tenant)', () => {
      assert.equal(
        isAuthorizedShopCatalogReader(
          {
            id: 'u_vendor_a',
            primaryRole: 'VENDOR_OWNER',
            tenant_permissions: { shp_a: ['product:read', 'shop:manage'] },
          },
          'shp_b',
        ),
        false,
      );
    });

    void it('HARDEN-BE-03: menolak fallback legacy shopId saat tenant_permissions terisi untuk akun multi-tenant', () => {
      assert.equal(
        isAuthorizedShopCatalogReader(
          {
            id: 'u_multi',
            primaryRole: 'VENDOR_OWNER',
            shopId: 'shp_b',
            tenant_permissions: { shp_a: ['product:read'] },
          },
          'shp_b',
        ),
        false,
      );

      // Legacy single-shop token tanpa tenant_permissions tetap kompatibel
      assert.equal(
        isAuthorizedShopCatalogReader(
          {
            id: 'u_legacy',
            primaryRole: 'VENDOR_OWNER',
            shopId: 'shp_b',
          },
          'shp_b',
        ),
        true,
      );
    });
  });

  void describe('SYNC-02 (CAT-15): buildCatalogCacheKey & LruTtlCache', () => {
    void it('menghasilkan cache key publik berbeda untuk minRating & slug', () => {
      const base = buildCatalogCacheKey({ page: 1, limit: 20 }, false);
      const rating4 = buildCatalogCacheKey({ page: 1, limit: 20, minRating: 4 }, false);
      const rating5 = buildCatalogCacheKey({ page: 1, limit: 20, minRating: 5 }, false);
      const withSlug = buildCatalogCacheKey({ page: 1, limit: 20, slug: 'laptop-x' }, false);

      assert.notEqual(base, rating4);
      assert.notEqual(rating4, rating5);
      assert.notEqual(base, withSlug);
    });

    void it('menghasilkan cache key vendor berbeda untuk hasDiscount, minPrice, maxPrice, inStock, minRating, productType', () => {
      const base = buildCatalogCacheKey({ shopId: 'shp_1', page: 1, limit: 10 }, true, 'shp_1');
      const discountTrue = buildCatalogCacheKey(
        { shopId: 'shp_1', page: 1, limit: 10, hasDiscount: true },
        true,
        'shp_1',
      );
      const discountFalse = buildCatalogCacheKey(
        { shopId: 'shp_1', page: 1, limit: 10, hasDiscount: false },
        true,
        'shp_1',
      );
      const withPrice = buildCatalogCacheKey(
        { shopId: 'shp_1', page: 1, limit: 10, minPrice: 100000, maxPrice: 500000 },
        true,
        'shp_1',
      );
      const withInStock = buildCatalogCacheKey(
        { shopId: 'shp_1', page: 1, limit: 10, inStock: true },
        true,
        'shp_1',
      );

      assert.notEqual(base, discountTrue);
      assert.notEqual(discountTrue, discountFalse);
      assert.notEqual(base, withPrice);
      assert.notEqual(base, withInStock);
    });

    void it('membedakan sortBy=price dari default sort (tidak tertimpa default latest)', () => {
      const defaultKey = buildCatalogCacheKey({ page: 1, limit: 20 }, false);
      const sortByPrice = buildCatalogCacheKey(
        { page: 1, limit: 20, sortBy: 'price', sortOrder: 'asc' },
        false,
      );
      assert.notEqual(defaultKey, sortByPrice);
    });

    void it('HARDEN-BE-03: anti delimiter-collision saat search mengandung "|" & kanonikalisasi alias sortBy/sortOrder', () => {
      const searchWithPipe = buildCatalogCacheKey(
        { page: 1, limit: 20, search: 'a|shp_1' },
        false,
      );
      const searchAndShop = buildCatalogCacheKey(
        { page: 1, limit: 20, search: 'a', shopId: 'shp_1' },
        false,
      );
      assert.notEqual(searchWithPipe, searchAndShop);

      const aliasSort = buildCatalogCacheKey(
        { page: 1, limit: 20, sortBy: 'created', sortOrder: 'descend' },
        false,
      );
      const canonicalSort = buildCatalogCacheKey(
        { page: 1, limit: 20, sortBy: 'createdAt', sortOrder: 'desc' },
        false,
      );
      assert.equal(aliasSort, canonicalSort);
    });

    void it('LruTtlCache hanya mengeviksi 1 entri tertua saat melebihi kapasitas (zero cache stampede)', () => {
      let now = 1_000_000;
      const cache = new LruTtlCache<string>(3, () => now);

      cache.set('k1', 'v1', 30);
      cache.set('k2', 'v2', 30);
      cache.set('k3', 'v3', 30);
      // Sentuh k1 agar menjadi most-recently-used; k2 sekarang paling lama
      assert.equal(cache.get('k1'), 'v1');

      cache.set('k4', 'v4', 30);

      assert.equal(cache.size, 3);
      assert.equal(cache.get('k2'), null); // evicted
      assert.equal(cache.get('k1'), 'v1'); // retained
      assert.equal(cache.get('k3'), 'v3'); // retained
      assert.equal(cache.get('k4'), 'v4'); // newly added

      // TTL expiration check
      now += 31_000;
      assert.equal(cache.get('k4'), null);
    });
  });

  void describe('SYNC-04: resolveCatalogOrderBy (Prioritas 4 Tingkat)', () => {
    void it('menggunakan urutan alami productType saat sort & sortBy tidak diisi', () => {
      assert.deepEqual(resolveCatalogOrderBy({ productType: '_deals' }), {
        discountPercent: 'desc',
      });
      assert.deepEqual(resolveCatalogOrderBy({ productType: '_featured_products' }), {
        totalSold: 'desc',
      });
      assert.deepEqual(resolveCatalogOrderBy({ productType: '_trending_products' }), [
        { ratingScore: 'desc' },
        { totalSold: 'desc' },
        { createdAt: 'desc' },
      ]);
      assert.deepEqual(resolveCatalogOrderBy({ productType: '_new_arrivals' }), {
        createdAt: 'desc',
      });
    });

    void it('memenangkan sort eksplisit di atas productType', () => {
      assert.deepEqual(
        resolveCatalogOrderBy({ productType: '_deals', sort: SortOption.PRICE_ASC }),
        { price: 'asc' },
      );
      assert.deepEqual(
        resolveCatalogOrderBy({ productType: '_deals', sort: SortOption.DISCOUNT_ASC }),
        { discountPercent: 'asc' },
      );
    });

    void it('memenangkan sortBy eksplisit di atas sort dan mendukung discountPercent', () => {
      assert.deepEqual(
        resolveCatalogOrderBy({
          productType: '_deals',
          sort: SortOption.PRICE_ASC,
          sortBy: 'discountPercent',
          sortOrder: 'desc',
        }),
        { discountPercent: 'desc' },
      );
    });

    void it('fallback ke createdAt desc bila semua kosong', () => {
      assert.deepEqual(resolveCatalogOrderBy({}), { createdAt: 'desc' });
    });
  });

  void describe('SYNC-05: Validation Guards', () => {
    void it('mendeteksi rentang harga minPrice > maxPrice', () => {
      assert.equal(isInvalidPriceRange(500_000, 100_000), true);
      assert.equal(isInvalidPriceRange(100_000, 100_000), false);
      assert.equal(isInvalidPriceRange(100_000, 500_000), false);
      assert.equal(isInvalidPriceRange(undefined, 500_000), false);
    });

    void it('parseSafePositiveInt melindungi NaN, negatif, nol, desimal, dan over-max', () => {
      assert.equal(parseSafePositiveInt('abc', 10, 50), 10);
      assert.equal(parseSafePositiveInt('-5', 10, 50), 10);
      assert.equal(parseSafePositiveInt('0', 10, 50), 10);
      assert.equal(parseSafePositiveInt('999', 10, 50), 50);
      assert.equal(parseSafePositiveInt('12.9', 10, 50), 12);
      assert.equal(parseSafePositiveInt(undefined, 8, 20), 8);
    });
  });

  void describe('SYNC-06: resolveVendorTotalStrategy', () => {
    void it('memakai EXACT_COUNT untuk hasDiscount=false dan kombinasi status + hasDiscount', () => {
      assert.equal(resolveVendorTotalStrategy({ hasDiscount: false }), 'EXACT_COUNT');
      assert.equal(
        resolveVendorTotalStrategy({ status: 'ACTIVE', hasDiscount: true }),
        'EXACT_COUNT',
      );
      assert.equal(
        resolveVendorTotalStrategy({ isActive: true, productType: '_deals' }),
        'EXACT_COUNT',
      );
      assert.equal(resolveVendorTotalStrategy({ minPrice: 50_000 }), 'EXACT_COUNT');
    });

    void it('menggunakan agregasi cepat untuk tab tunggal (ALL / ACTIVE / INACTIVE / PROMO)', () => {
      assert.equal(resolveVendorTotalStrategy({}), 'STATUS_ALL');
      assert.equal(resolveVendorTotalStrategy({ status: 'ACTIVE' }), 'STATUS_ACTIVE');
      assert.equal(resolveVendorTotalStrategy({ status: 'INACTIVE' }), 'STATUS_INACTIVE');
      assert.equal(resolveVendorTotalStrategy({ hasDiscount: true }), 'STATUS_PROMO');
      assert.equal(resolveVendorTotalStrategy({ productType: '_deals' }), 'STATUS_PROMO');
    });
  });

  void describe('Phase 2 Hardening: Dynamic MAX_CATALOG_PRICE & Zero-Dependency HTML Sanitizer', () => {
    void it('resolveMaxCatalogPrice membaca override env valid dan fallback aman ke Rp 1 Miliar', () => {
      assert.equal(resolveMaxCatalogPrice({}), DEFAULT_MAX_CATALOG_PRICE);
      assert.equal(resolveMaxCatalogPrice({ MAX_CATALOG_PRICE: '250000000' }), 250_000_000);
      assert.equal(resolveMaxCatalogPrice({ MAX_CATALOG_PRICE: '-500' }), DEFAULT_MAX_CATALOG_PRICE);
      assert.equal(resolveMaxCatalogPrice({ MAX_CATALOG_PRICE: 'invalid' }), DEFAULT_MAX_CATALOG_PRICE);
    });

    void it('sanitizeProductDescriptionHtml menghapus script/iframe/onerror/javascript: namun mempertahankan formatting aman', () => {
      const dirty =
        '<p><strong>Laptop Pro</strong></p><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:evil()">Klik</a><ul><li>RAM 16GB</li></ul>';
      const clean = sanitizeProductDescriptionHtml(dirty);
      assert.ok(clean.includes('<p><strong>Laptop Pro</strong></p>'));
      assert.ok(clean.includes('<ul><li>RAM 16GB</li></ul>'));
      assert.equal(clean.includes('<script'), false);
      assert.equal(clean.includes('onerror'), false);
      assert.equal(clean.includes('javascript:'), false);
    });

    void it('sanitizeProductDescriptionHtml menolak nested tag, slash attributes, encoded URI, dan SVG data URI', () => {
      assert.equal(
        sanitizeProductDescriptionHtml(
          '<scr<script>ipt>alert(1)</scr</script>ipt><p>OK</p>',
        ),
        '<p>OK</p>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml(
          '<img/onerror=alert(1)><a/onclick=alert(2) href="https://larisin.com">Link</a>',
        ),
        '<a href="https://larisin.com" rel="noopener noreferrer" target="_blank">Link</a>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml(
          '<a href="&#106;avascript:alert(1)">Bad</a><a href="java&#x09;script:alert(2)">Bad2</a>',
        ),
        '<a>Bad</a><a>Bad2</a>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml(
          '<a href="data:image/svg+xml,<svg onload=alert(1)>">SVG</a><img src=x onerror=alert(1)',
        ),
        '<a>SVG</a>',
      );
    });

    void it('POLISH-01 menutup raw-text self-closing leak, asymmetric nested tag, void embed, dan attribute smuggling', () => {
      assert.equal(
        sanitizeProductDescriptionHtml('<script/>alert(1)</script><p>OK</p>'),
        '<p>OK</p>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml('<style/>body{color:red}</style><p>OK</p>'),
        '<p>OK</p>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml('<embed src="evil.swf"><p>OK</p>'),
        '<p>OK</p>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml('<svg><svg/><rect/></svg><p>OK</p>'),
        '<p>OK</p>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml(
          '<sc<script>ript>alert(1)</scr</script>ipt><p>OK</p>',
        ),
        '<p>OK</p>',
      );
      assert.equal(
        sanitizeProductDescriptionHtml(
          '<a title="href=https://good.com" href="javascript:evil()">X</a>',
        ),
        '<a>X</a>',
      );
    });
  });
});
