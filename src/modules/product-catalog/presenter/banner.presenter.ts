import type { SequenceUpdateInstruction } from '../domain/banner-sequence.policy.js';

export interface BannerSequenceSnapshotDto {
  id: string;
  title: string;
  previousSequence: number;
  currentSequence: number;
}

export interface ReorderBannerResultDto {
  movedBanner: BannerSequenceSnapshotDto;
  swappedWithBanner: BannerSequenceSnapshotDto;
  updatedCount: number;
}

export interface PresentReorderBannerInput {
  movedBanner: SequenceUpdateInstruction;
  swappedWithBanner: SequenceUpdateInstruction;
  updatedCount: number;
}

function toSequenceSnapshot(
  instruction: SequenceUpdateInstruction,
): BannerSequenceSnapshotDto {
  return {
    id: instruction.id,
    title: instruction.title,
    previousSequence: instruction.previousSequence,
    currentSequence: instruction.newSequence,
  };
}

/**
 * Pure Delivery Presenter — menerjemahkan hasil Domain Policy (`newSequence`)
 * menjadi bentuk Kontrak API resmi (`currentSequence`).
 */
export function presentReorderBannerResult(
  input: PresentReorderBannerInput,
): ReorderBannerResultDto {
  return {
    movedBanner: toSequenceSnapshot(input.movedBanner),
    swappedWithBanner: toSequenceSnapshot(input.swappedWithBanner),
    updatedCount: input.updatedCount,
  };
}
