/**
 * Pure Domain Policy — Pengaturan Urutan Banner Promo (`PROMO-BRIEF-01` / `BE-02`)
 *
 * ATURAN CLEAN ARCHITECTURE:
 * - 0 import dari `@nestjs/*` atau `@prisma/*`
 * - 0 tipe longgar (`any`)
 * - 100% pure function (tidak mengubah array input secara langsung / immutable)
 */

export type ReorderDirection = 'UP' | 'DOWN';

export interface BannerSequenceItem {
  id: string;
  title: string;
  sequence: number;
}

export interface SequenceUpdateInstruction {
  id: string;
  title: string;
  previousSequence: number;
  newSequence: number;
}

export type BannerSequenceSwapDecision =
  | {
    allowed: true;
    movedBanner: SequenceUpdateInstruction;
    swappedWithBanner: SequenceUpdateInstruction;
    /** Hanya baris yang nilai `sequence`-nya berubah (termasuk auto-healing rapat 1..N) */
    mutations: SequenceUpdateInstruction[];
  }
  | {
    allowed: false;
    errorCode: 'BANNER_NOT_FOUND' | 'BANNER_SEQUENCE_OUT_OF_BOUNDS';
    userMessage: string;
    currentSequence?: number;
  };

/**
 * Menghitung perpindahan 1 tingkat (`UP` / `DOWN`) beserta auto-healing urutan rapat `1..N`.
 */
export function computeBannerSequenceSwap(
  orderedBanners: readonly BannerSequenceItem[],
  targetBannerId: string,
  direction: ReorderDirection,
): BannerSequenceSwapDecision {
  const targetIndex = orderedBanners.findIndex((item) => item.id === targetBannerId);
  if (targetIndex <= -1) {
    return { allowed: false, errorCode: 'BANNER_NOT_FOUND', userMessage: 'Banner promo tidak ditemukan atau telah dihapus.' };
  }

  const neighborIndex = direction === 'UP' ? targetIndex - 1 : targetIndex + 1;
  // jaga batas array, jangan sampai out-of-bounds
  if (neighborIndex < 0 || neighborIndex >= orderedBanners.length) {
    const isTop = neighborIndex < 0;
    return {
      allowed: false,
      errorCode: 'BANNER_SEQUENCE_OUT_OF_BOUNDS',
      userMessage: isTop
        ? 'Banner promo sudah berada di urutan paling atas dan tidak dapat digeser naik lagi.'
        : 'Banner promo sudah berada di urutan paling bawah dan tidak dapat digeser turun lagi.',
      currentSequence: isTop ? 1 : orderedBanners.length,
    };
  }

  const reordered = [...orderedBanners];

  const targetItem = reordered[targetIndex];
  const neighborItem = reordered[neighborIndex];
  reordered[targetIndex] = neighborItem;
  reordered[neighborIndex] = targetItem;


  const mutations: SequenceUpdateInstruction[] = [];
  let movedBanner: SequenceUpdateInstruction | undefined;
  let swappedWithBanner: SequenceUpdateInstruction | undefined;

  reordered.forEach((item, index) => {
    const expectedSequence = index + 1;
    const mutation: SequenceUpdateInstruction = {
      id: item.id,
      title: item.title,
      previousSequence: item.sequence,
      newSequence: expectedSequence,
    };
    if (item.sequence !== expectedSequence) {
      mutations.push(mutation);
    }
    if (item.id === targetBannerId) {
      movedBanner = mutation;
    } else if (item.id === neighborItem.id) {
      swappedWithBanner = mutation;
    }
  });

  if (!movedBanner || !swappedWithBanner) {
    return { allowed: false, errorCode: 'BANNER_NOT_FOUND', userMessage: 'Banner promo tidak ditemukan atau telah dihapus.' };
  }

  return { allowed: true, movedBanner, swappedWithBanner, mutations };

}

/**
 * Merapatkan urutan banner tersisa menjadi `1..N` setelah operasi hapus (`DELETE`).
 *
 * Contoh pola Pure Domain Policy:
 * - Tidak mengubah array input (`orderedBanners` bertipe `readonly`)
 * - Tidak ada import database/HTTP
 * - Hanya mencatat baris yang nilainya benar-benar berubah (`item.sequence !== expectedSequence`)
 */
export function normalizeContiguousBannerSequences(
  orderedBanners: readonly BannerSequenceItem[],
): SequenceUpdateInstruction[] {
  const mutations: SequenceUpdateInstruction[] = [];

  orderedBanners.forEach((item, index) => {
    const expectedSequence = index + 1;

    if (item.sequence !== expectedSequence) {
      mutations.push({
        id: item.id,
        title: item.title,
        previousSequence: item.sequence,
        newSequence: expectedSequence,
      });
    }
  });

  return mutations;
}
