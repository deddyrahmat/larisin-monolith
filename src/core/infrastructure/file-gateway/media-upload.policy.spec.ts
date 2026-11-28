import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectBufferMimeType,
  verifyFileMagicBytes,
  parseImageDimensions,
  MEDIA_UPLOAD_POLICIES,
} from './media-upload.policy.js';
import { isValidSafeStorageUrl } from '../../validators/safe-storage-url.validator.js';
import { BadRequestAppException } from '../../exceptions/app.exception.js';

void describe('MediaUploadPolicy & SafeStorageUrl Security', () => {
  void it('detects valid JPEG, PNG, WEBP, and PDF magic bytes', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
    const pdf = Buffer.from('%PDF-1.7\n...', 'ascii');

    assert.equal(detectBufferMimeType(jpeg), 'image/jpeg');
    assert.equal(detectBufferMimeType(png), 'image/png');
    assert.equal(detectBufferMimeType(webp), 'image/webp');
    assert.equal(detectBufferMimeType(pdf), 'application/pdf');
  });

  void it('rejects SVG XSS payloads and spoofed binaries disguised as JPEG', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const exe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1');

    assert.throws(
      () => verifyFileMagicBytes(svg, 'image/svg+xml', MEDIA_UPLOAD_POLICIES['profile-avatar'].allowedMimeTypes),
      BadRequestAppException,
    );
    assert.throws(
      () => verifyFileMagicBytes(exe, 'image/jpeg', MEDIA_UPLOAD_POLICIES['profile-avatar'].allowedMimeTypes),
      BadRequestAppException,
    );
  });

  void it('rejects PDF-as-image polyglot mismatch even on KYC policy', () => {
    const pdf = Buffer.from('%PDF-1.4...', 'ascii');
    assert.throws(
      () => verifyFileMagicBytes(pdf, 'image/jpeg', MEDIA_UPLOAD_POLICIES['vendor-onboarding-ktp'].allowedMimeTypes),
      BadRequestAppException,
    );
    assert.equal(
      verifyFileMagicBytes(pdf, 'application/pdf', MEDIA_UPLOAD_POLICIES['vendor-onboarding-ktp'].allowedMimeTypes),
      'application/pdf',
    );
  });

  void it('parses PNG IHDR dimensions accurately', () => {
    const png = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(1024, 16);
    png.writeUInt32BE(768, 20);

    const dims = parseImageDimensions(png, 'image/png');
    assert.deepEqual(dims, { width: 1024, height: 768 });
  });

  void it('validates safe storage URLs and rejects XSS/SSRF payloads', () => {
    assert.equal(isValidSafeStorageUrl('http://127.0.0.1:9000/bucket/users/u1/avatar.webp'), true);
    assert.equal(isValidSafeStorageUrl('https://cdn.larisin.com/users/u1/avatar.webp'), true);
    assert.equal(isValidSafeStorageUrl('/files/users/u1/avatar.webp'), true);
    assert.equal(isValidSafeStorageUrl('019e19b8-0b5e-7a3b-a8c2-19f8e5c4d2a9', { allowUuid: true }), true);

    assert.equal(isValidSafeStorageUrl('javascript:alert(1)'), false);
    assert.equal(isValidSafeStorageUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isValidSafeStorageUrl('https://evil.attacker.example/steal.png'), false);
    assert.equal(isValidSafeStorageUrl('/files/../../etc/passwd'), false);
  });
});
