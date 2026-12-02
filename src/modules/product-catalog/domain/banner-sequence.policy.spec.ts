import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBannerSequenceSwap,
  normalizeContiguousBannerSequences,
  type BannerSequenceItem,
} from './banner-sequence.policy.js';

function applyMutations(
  items: readonly BannerSequenceItem[],
  mutations: readonly { id: string; newSequence: number }[],
): Map<string, number> {
  const result = new Map(items.map((item) => [item.id, item.sequence]));
  for (const mutation of mutations) {
    result.set(mutation.id, mutation.newSequence);
  }
  return result;
}

void describe('Banner Sequence Pure Domain Policy (BE-02 / AC-01)', () => {
  void it('1. Swap UP pada urutan #2 menukarnya ke #1 dan tetangga #1 turun ke #2', () => {
    const banners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Teknologi', sequence: 1 },
      { id: 'b2', title: 'Fashion', sequence: 2 },
      { id: 'b3', title: 'Kecantikan', sequence: 3 },
    ];

    const decision = computeBannerSequenceSwap(banners, 'b2', 'UP');

    assert.equal(decision.allowed, true);
    assert.deepEqual(decision.movedBanner, {
      id: 'b2',
      title: 'Fashion',
      previousSequence: 2,
      newSequence: 1,
    });
    assert.deepEqual(decision.swappedWithBanner, {
      id: 'b1',
      title: 'Teknologi',
      previousSequence: 1,
      newSequence: 2,
    });
    assert.equal(decision.mutations.length, 2);
    // Pastikan array input asli tidak termutasi (immutable)
    assert.equal(banners[0]?.id, 'b1');
    assert.equal(banners[1]?.id, 'b2');
  });

  void it('2. Swap DOWN pada urutan #1 menukarnya ke #2 dan tetangga #2 naik ke #1', () => {
    const banners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Fashion', sequence: 1 },
      { id: 'b2', title: 'Teknologi', sequence: 2 },
      { id: 'b3', title: 'Kecantikan', sequence: 3 },
    ];

    const decision = computeBannerSequenceSwap(banners, 'b1', 'DOWN');

    assert.equal(decision.allowed, true);
    assert.deepEqual(decision.movedBanner, {
      id: 'b1',
      title: 'Fashion',
      previousSequence: 1,
      newSequence: 2,
    });
    assert.deepEqual(decision.swappedWithBanner, {
      id: 'b2',
      title: 'Teknologi',
      previousSequence: 2,
      newSequence: 1,
    });
    assert.equal(decision.mutations.length, 2);
  });

  void it('3. Swap UP pada indeks 0 (urutan paling atas) ditolak BANNER_SEQUENCE_OUT_OF_BOUNDS', () => {
    const banners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Teknologi', sequence: 1 },
      { id: 'b2', title: 'Fashion', sequence: 2 },
    ];

    const decision = computeBannerSequenceSwap(banners, 'b1', 'UP');

    assert.equal(decision.allowed, false);
    assert.equal(decision.errorCode, 'BANNER_SEQUENCE_OUT_OF_BOUNDS');
    assert.equal(decision.currentSequence, 1);
  });

  void it('4. Swap DOWN pada indeks terakhir (N-1) ditolak BANNER_SEQUENCE_OUT_OF_BOUNDS', () => {
    const banners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Teknologi', sequence: 1 },
      { id: 'b2', title: 'Fashion', sequence: 2 },
      { id: 'b3', title: 'Otomotif', sequence: 3 },
    ];

    const decision = computeBannerSequenceSwap(banners, 'b3', 'DOWN');

    assert.equal(decision.allowed, false);
    assert.equal(decision.errorCode, 'BANNER_SEQUENCE_OUT_OF_BOUNDS');
    assert.equal(decision.currentSequence, 3);
  });

  void it('5. Daftar hanya berisi 1 banner: UP dan DOWN keduanya ditolak BANNER_SEQUENCE_OUT_OF_BOUNDS', () => {
    const singleBanner: BannerSequenceItem[] = [
      { id: 'b1', title: 'Promo Tunggal', sequence: 1 },
    ];

    const upDecision = computeBannerSequenceSwap(singleBanner, 'b1', 'UP');
    assert.equal(upDecision.allowed, false);
    assert.equal(upDecision.errorCode, 'BANNER_SEQUENCE_OUT_OF_BOUNDS');

    const downDecision = computeBannerSequenceSwap(singleBanner, 'b1', 'DOWN');
    assert.equal(downDecision.allowed, false);
    assert.equal(downDecision.errorCode, 'BANNER_SEQUENCE_OUT_OF_BOUNDS');
  });

  void it('6. Auto-healing daftar berlubang [1, 2, 5, 8] saat swap UP pada 5 -> hasil rapat [1, 2, 3, 4] (3 mutasi)', () => {
    const gappedBanners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Banner 1', sequence: 1 },
      { id: 'b2', title: 'Banner 2', sequence: 2 },
      { id: 'b3', title: 'Banner 3', sequence: 5 },
      { id: 'b4', title: 'Banner 4', sequence: 8 },
    ];

    const decision = computeBannerSequenceSwap(gappedBanners, 'b3', 'UP');

    assert.equal(decision.allowed, true);
    assert.equal(decision.movedBanner.id, 'b3');
    assert.equal(decision.movedBanner.previousSequence, 5);
    assert.equal(decision.movedBanner.newSequence, 2);
    assert.equal(decision.swappedWithBanner.id, 'b2');
    assert.equal(decision.swappedWithBanner.previousSequence, 2);
    assert.equal(decision.swappedWithBanner.newSequence, 3);
    assert.equal(decision.mutations.length, 3);

    const finalMap = applyMutations(gappedBanners, decision.mutations);
    assert.equal(finalMap.get('b1'), 1);
    assert.equal(finalMap.get('b3'), 2);
    assert.equal(finalMap.get('b2'), 3);
    assert.equal(finalMap.get('b4'), 4);
  });

  void it('7. Daftar dengan sequence duplikat lama [1, 1, 2] saat swap -> hasil rapat [1, 2, 3]', () => {
    const duplicatedBanners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Banner A', sequence: 1 },
      { id: 'b2', title: 'Banner B', sequence: 1 },
      { id: 'b3', title: 'Banner C', sequence: 2 },
    ];

    const decision = computeBannerSequenceSwap(duplicatedBanners, 'b1', 'DOWN');

    assert.equal(decision.allowed, true);
    const finalMap = applyMutations(duplicatedBanners, decision.mutations);
    assert.equal(finalMap.get('b2'), 1);
    assert.equal(finalMap.get('b1'), 2);
    assert.equal(finalMap.get('b3'), 3);
  });

  void it('8. normalizeContiguousBannerSequences pasca-hapus [1, 3, 4, 5] -> [1, 2, 3, 4] (3 mutasi)', () => {
    const remaining: BannerSequenceItem[] = [
      { id: 'b1', title: 'Banner 1', sequence: 1 },
      { id: 'b3', title: 'Banner 3', sequence: 3 },
      { id: 'b4', title: 'Banner 4', sequence: 4 },
      { id: 'b5', title: 'Banner 5', sequence: 5 },
    ];

    const mutations = normalizeContiguousBannerSequences(remaining);

    assert.equal(mutations.length, 3);
    assert.deepEqual(
      mutations.map((m) => ({ id: m.id, prev: m.previousSequence, next: m.newSequence })),
      [
        { id: 'b3', prev: 3, next: 2 },
        { id: 'b4', prev: 4, next: 3 },
        { id: 'b5', prev: 5, next: 4 },
      ],
    );
  });

  void it('9. ID target tidak ditemukan ditolak BANNER_NOT_FOUND', () => {
    const banners: BannerSequenceItem[] = [
      { id: 'b1', title: 'Teknologi', sequence: 1 },
      { id: 'b2', title: 'Fashion', sequence: 2 },
    ];

    const decision = computeBannerSequenceSwap(banners, 'id-tidak-ada', 'UP');

    assert.equal(decision.allowed, false);
    assert.equal(decision.errorCode, 'BANNER_NOT_FOUND');
  });
});
