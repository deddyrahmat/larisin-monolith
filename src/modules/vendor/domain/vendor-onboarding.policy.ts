import { VerificationStatus } from '@prisma/client-vendor';

export type OnboardingState = 'NOT_REGISTERED' | 'KYC_REQUIRED' | 'KYC_PENDING' | 'KYC_REJECTED' | 'VERIFIED' | 'SUSPENDED';
export type NextAction = 'REGISTER_SHOP' | 'SUBMIT_KYC' | 'WAIT_REVIEW' | 'RESUBMIT_KYC' | 'OPEN_SELLER_CENTER' | 'CONTACT_SUPPORT';

export function resolveOnboarding(shop: { status: string; verificationStatus: string } | null) {
  if (!shop) {
    return { state: 'NOT_REGISTERED', nextAction: 'REGISTER_SHOP', sellerCenterEligible: false } as const;
  }
  
  if (shop.status === 'SUSPENDED') {
    return { state: 'SUSPENDED', nextAction: 'CONTACT_SUPPORT', sellerCenterEligible: true } as const;
  }

  switch (shop.verificationStatus) {
    case VerificationStatus.VERIFIED:
      return { state: 'VERIFIED', nextAction: 'OPEN_SELLER_CENTER', sellerCenterEligible: true } as const;
    case VerificationStatus.PENDING_REVIEW:
      return { state: 'KYC_PENDING', nextAction: 'WAIT_REVIEW', sellerCenterEligible: true } as const;
    case VerificationStatus.REJECTED:
      return { state: 'KYC_REJECTED', nextAction: 'RESUBMIT_KYC', sellerCenterEligible: true } as const;
    default:
      return { state: 'KYC_REQUIRED', nextAction: 'SUBMIT_KYC', sellerCenterEligible: true } as const;
  }
}
