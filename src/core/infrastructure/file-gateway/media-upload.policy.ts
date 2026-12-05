import { BadRequestAppException } from '../../exceptions/app.exception.js';
import { ErrorCode } from '../../exceptions/error-codes.js';

export type MediaUploadContext =
  | 'profile-avatar'
  | 'vendor-onboarding-ktp'
  | 'vendor-onboarding-npwp'
  | 'vendor-onboarding-logo'
  | 'vendor-onboarding-banner';

export interface MediaUploadPolicy {
  readonly context: string;
  readonly allowedMimeTypes: readonly string[];
  readonly maxFileSizeBytes: number;
  readonly maxDimensionPx?: number;
  readonly isSensitivePii?: boolean;
  readonly blockPlatformStaff?: boolean;
  readonly tokenEnvKey:
    | 'USER_FILE_GATEWAY_TOKEN'
    | 'VENDOR_FILE_GATEWAY_TOKEN'
    | 'PRODUCT_FILE_GATEWAY_TOKEN';
  readonly resolveFolder: (userId: string) => string;
}

const MB = 1024 * 1024;
const DEFAULT_MAX_DIMENSION = 4096;
const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const CATALOG_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] as const;
const KYC_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

export const MEDIA_UPLOAD_POLICIES: Record<MediaUploadContext, MediaUploadPolicy> = {
  'profile-avatar': {
    context: 'profile-avatar',
    allowedMimeTypes: IMAGE_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    tokenEnvKey: 'USER_FILE_GATEWAY_TOKEN',
    resolveFolder: (userId) => `users/${userId}/avatar`,
  },
  'vendor-onboarding-ktp': {
    context: 'vendor-onboarding-ktp',
    allowedMimeTypes: KYC_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    isSensitivePii: true,
    blockPlatformStaff: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
    resolveFolder: (userId) => `vendors/pending/${userId}/ktp`,
  },
  'vendor-onboarding-npwp': {
    context: 'vendor-onboarding-npwp',
    allowedMimeTypes: KYC_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    isSensitivePii: true,
    blockPlatformStaff: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
    resolveFolder: (userId) => `vendors/pending/${userId}/npwp`,
  },
  'vendor-onboarding-logo': {
    context: 'vendor-onboarding-logo',
    allowedMimeTypes: IMAGE_MIME_TYPES,
    maxFileSizeBytes: 2 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    blockPlatformStaff: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
    resolveFolder: (userId) => `vendors/pending/${userId}/logo`,
  },
  'vendor-onboarding-banner': {
    context: 'vendor-onboarding-banner',
    allowedMimeTypes: IMAGE_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    blockPlatformStaff: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
    resolveFolder: (userId) => `vendors/pending/${userId}/banner`,
  },
};

export const VENDOR_SHOP_MEDIA_POLICIES: Record<
  'ktp' | 'npwp' | 'logo' | 'banner' | 'document',
  Omit<MediaUploadPolicy, 'resolveFolder'>
> = {
  ktp: {
    context: 'vendor-shop-ktp',
    allowedMimeTypes: KYC_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    isSensitivePii: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
  },
  npwp: {
    context: 'vendor-shop-npwp',
    allowedMimeTypes: KYC_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    isSensitivePii: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
  },
  document: {
    context: 'vendor-shop-document',
    allowedMimeTypes: KYC_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    isSensitivePii: true,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
  },
  logo: {
    context: 'vendor-shop-logo',
    allowedMimeTypes: IMAGE_MIME_TYPES,
    maxFileSizeBytes: 2 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
  },
  banner: {
    context: 'vendor-shop-banner',
    allowedMimeTypes: IMAGE_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN',
  },
};

export const PRODUCT_CATALOG_MEDIA_POLICIES: Record<
  'productImage' | 'bannerDesktop' | 'bannerMobile',
  Omit<MediaUploadPolicy, 'resolveFolder'>
> = {
  productImage: {
    context: 'product-catalog-image',
    allowedMimeTypes: CATALOG_IMAGE_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    tokenEnvKey: 'PRODUCT_FILE_GATEWAY_TOKEN',
  },
  bannerDesktop: {
    context: 'promo-banner-desktop',
    allowedMimeTypes: CATALOG_IMAGE_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    tokenEnvKey: 'PRODUCT_FILE_GATEWAY_TOKEN',
  },
  bannerMobile: {
    context: 'promo-banner-mobile',
    allowedMimeTypes: CATALOG_IMAGE_MIME_TYPES,
    maxFileSizeBytes: 5 * MB,
    maxDimensionPx: DEFAULT_MAX_DIMENSION,
    tokenEnvKey: 'PRODUCT_FILE_GATEWAY_TOKEN',
  },
};

export function isMediaUploadContext(value: string): value is MediaUploadContext {
  return Object.prototype.hasOwnProperty.call(MEDIA_UPLOAD_POLICIES, value);
}

/**
 * Inspect binary magic bytes (O(1) slice) to prevent MIME/extension spoofing & XSS payloads.
 */
export function detectBufferMimeType(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 4) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // AVIF: .... "ftypavif" or "ftypavis"
  if (
    buffer.length >= 12 &&
    buffer.subarray(4, 8).toString('ascii') === 'ftyp' &&
    ['avif', 'avis'].includes(buffer.subarray(8, 12).toString('ascii'))
  ) {
    return 'image/avif';
  }

  // PDF: "%PDF-" (25 50 44 46 2D)
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  return null;
}

export function verifyFileMagicBytes(
  buffer: Buffer,
  declaredMime: string,
  allowedMimeTypes: readonly string[],
): string {
  const normalizedDeclared = declaredMime.toLowerCase() === 'image/jpg'
    ? 'image/jpeg'
    : declaredMime.toLowerCase();

  if (!allowedMimeTypes.includes(normalizedDeclared)) {
    throw new BadRequestAppException(
      `Format file tidak didukung. Gunakan: ${allowedMimeTypes.join(', ')}`,
      ErrorCode.MEDIA_TYPE_NOT_ALLOWED,
      { declaredMime },
    );
  }

  const detectedMime = detectBufferMimeType(buffer);
  if (!detectedMime || !allowedMimeTypes.includes(detectedMime)) {
    throw new BadRequestAppException(
      'Isi file tidak valid atau rusak. Pastikan file asli sesuai format yang diizinkan.',
      ErrorCode.MEDIA_TYPE_NOT_ALLOWED,
      { declaredMime, detectedMime },
    );
  }

  // Prevent image-vs-pdf polyglot mismatch
  const declaredIsPdf = normalizedDeclared === 'application/pdf';
  const detectedIsPdf = detectedMime === 'application/pdf';
  if (declaredIsPdf !== detectedIsPdf) {
    throw new BadRequestAppException(
      'Tipe konten file tidak sesuai dengan ekstensi/header yang dikirim.',
      ErrorCode.MEDIA_TYPE_NOT_ALLOWED,
      { declaredMime, detectedMime },
    );
  }

  return detectedMime;
}

/**
 * Lightweight image header dimension parser (PNG IHDR, JPEG SOF, WEBP VP8/VP8L/VP8X)
 * to reject decompression bombs before forwarding to File Gateway.
 */
export function parseImageDimensions(
  buffer: Buffer,
  mimeType: string,
): { width: number; height: number } | null {
  try {
    if (mimeType === 'image/png' && buffer.length >= 24) {
      if (buffer.subarray(12, 16).toString('ascii') === 'IHDR') {
        return {
          width: buffer.readUInt32BE(16),
          height: buffer.readUInt32BE(20),
        };
      }
    }

    if (mimeType === 'image/jpeg') {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buffer[offset + 1];
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          return {
            height: buffer.readUInt16BE(offset + 5),
            width: buffer.readUInt16BE(offset + 7),
          };
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) {
          offset += 2;
          continue;
        }
        const segmentLength = buffer.readUInt16BE(offset + 2);
        if (segmentLength < 2) break;
        offset += 2 + segmentLength;
      }
    }

    if (mimeType === 'image/webp' && buffer.length >= 30) {
      const chunkHeader = buffer.subarray(12, 16).toString('ascii');
      if (chunkHeader === 'VP8 ' && buffer.length >= 30) {
        return {
          width: buffer.readUInt16LE(26) & 0x3fff,
          height: buffer.readUInt16LE(28) & 0x3fff,
        };
      }
      if (chunkHeader === 'VP8L' && buffer.length >= 25) {
        const b0 = buffer[21];
        const b1 = buffer[22];
        const b2 = buffer[23];
        const b3 = buffer[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width, height };
      }
      if (chunkHeader === 'VP8X' && buffer.length >= 30) {
        const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
        const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
        return { width, height };
      }
    }
  } catch {
    return null;
  }

  return null;
}
