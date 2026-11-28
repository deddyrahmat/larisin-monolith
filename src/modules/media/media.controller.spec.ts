import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MediaController } from './media.controller.js';
import { UserMediaController } from '../user/controller/user-media.controller.js';
import {
  MediaKind,
  VendorMediaController,
} from '../vendor/controller/vendor-media.controller.js';
import { MediaUploadRateLimiter } from '../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  TooManyRequestsAppException,
} from '../../core/exceptions/app.exception.js';

void describe('Media Upload Controllers & Rate Limiter Security', () => {
  const mockUploader = {
    uploadWithPolicy: async (_req: any, folder: string, policy: any) => ({
      fileId: 'f_123',
      url: `http://127.0.0.1:9000/bucket/${folder}/img.webp`,
      public_url: `http://127.0.0.1:9000/bucket/${folder}/img.webp`,
      originalName: 'img.webp',
      mimeType: 'image/webp',
      size: 1234,
      isOptimized: true,
      _policyMax: policy.maxFileSizeBytes,
    }),
  } as any;

  const mockConfig = { get: () => undefined } as any;
  const mockHttp = {} as any;
  const createLimiter = () => new MediaUploadRateLimiter({ getClient: () => null } as any);

  void it('rejects unknown upload context', async () => {
    const controller = new MediaController(mockUploader, mockConfig, mockHttp, createLimiter());
    await assert.rejects(
      () =>
        controller.uploadStatelessMedia(
          'unknown-context',
          { sub: 'u_1', id: 'u_1', email: 'a@b.com', primaryRole: 'CUSTOMER' } as any,
          {},
        ),
      BadRequestAppException,
    );
  });

  void it('blocks platform admin/staff from vendor onboarding media contexts', async () => {
    const controller = new MediaController(mockUploader, mockConfig, mockHttp, createLimiter());
    await assert.rejects(
      () =>
        controller.uploadStatelessMedia(
          'vendor-onboarding-ktp',
          { sub: 'adm_1', id: 'adm_1', email: 'admin@larisin.com', primaryRole: 'ADMIN' } as any,
          {},
        ),
      ForbiddenAppException,
    );
  });

  void it('uploads profile-avatar scoped to authenticated userId and returns canonical payload', async () => {
    const controller = new MediaController(mockUploader, mockConfig, mockHttp, createLimiter());
    const res = await controller.uploadStatelessMedia(
      'profile-avatar',
      { sub: 'usr_99', id: 'usr_99', email: 'u@larisin.com', primaryRole: 'CUSTOMER' } as any,
      {},
    );
    assert.equal(res.success, true);
    assert.equal(res.data.fileId, 'f_123');
    assert.ok(res.data.url.includes('users/usr_99/avatar'));
    assert.equal(res.data.url, res.data.public_url);
  });

  void it('blocks IDOR on legacy UserMediaController when userId != authenticated user', async () => {
    const userMedia = new UserMediaController(mockUploader, createLimiter());
    await assert.rejects(
      () =>
        userMedia.uploadAvatar(
          'victim_user_id',
          { sub: 'attacker_id', id: 'attacker_id', email: 'x@y.com' } as any,
          {},
        ),
      ForbiddenAppException,
    );
  });

  void it('enforces shared rate limit across MediaController, UserMediaController, and VendorMediaController even without Redis', async () => {
    const limiter = createLimiter();
    const mediaController = new MediaController(mockUploader, mockConfig, mockHttp, limiter);
    const userMedia = new UserMediaController(mockUploader, limiter);
    const vendorMedia = new VendorMediaController(mockUploader, limiter);
    const user = { sub: 'flood_user', id: 'flood_user', email: 'f@larisin.com', primaryRole: 'CUSTOMER' } as any;

    for (let i = 0; i < 5; i++) {
      await mediaController.uploadStatelessMedia('profile-avatar', user, {});
      await userMedia.uploadAvatar('flood_user', user, {});
      await vendorMedia.uploadOnboarding(user, MediaKind.LOGO, {});
    }

    // 16th request within 60s window across any endpoint must throw TooManyRequestsAppException
    await assert.rejects(
      () => vendorMedia.uploadForShop(user, 'shop_1', MediaKind.KTP, {}),
      TooManyRequestsAppException,
    );
  });

  void it('returns standardized { success, message, data } envelope on VendorMediaController', async () => {
    const vendorMedia = new VendorMediaController(mockUploader, createLimiter());
    const user = { sub: 'seller_1', id: 'seller_1', email: 's@larisin.com', primaryRole: 'CUSTOMER' } as any;

    const onboardingRes = await vendorMedia.uploadOnboarding(user, MediaKind.KTP, {});
    assert.equal(onboardingRes.success, true);
    assert.equal(onboardingRes.data.fileId, 'f_123');
    assert.ok(onboardingRes.data.url.includes('vendors/pending/seller_1/ktp'));

    const shopRes = await vendorMedia.uploadForShop(user, 'shop_42', MediaKind.BANNER, {});
    assert.equal(shopRes.success, true);
    assert.equal(shopRes.data.fileId, 'f_123');
    assert.ok(shopRes.data.url.includes('vendors/shop_42/banner'));
  });
});
